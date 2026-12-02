import { promises as dns } from "node:dns";
import { domainToASCII } from "node:url";
import type { VerityResponse } from "../contracts/verity-response.js";
import { normalizeEvidence } from "../evidence/normalize.js";

export interface EmailSecurityAnswer {
  domain: string;
  mx_records: Array<{ exchange: string; priority: number }>;
  spf_present: boolean;
  spf_records: string[];
  dmarc_present: boolean;
  dmarc_records: string[];
  dmarc_policy?: "none" | "quarantine" | "reject" | "unknown";
}

export interface EmailSecurityOptions {
  resolveImpl?: typeof dns.resolve;
  timeoutMs?: number;
  now?: () => string;
}

type EmailDnsLookupAnswer = {
  domain: string;
  record_type: string;
  dns_type: string;
  lookup_ok: boolean;
  record_exists?: boolean;
  records: unknown[];
  dns_status: "answer" | "no_data" | "nxdomain" | "unavailable" | "invalid_request";
};

const EMAIL_DNS_TYPES = new Set(["A", "AAAA", "CAA", "CNAME", "MX", "NAPTR", "NS", "PTR", "SOA", "SRV", "TXT", "TLSA", "HTTPS"]);
const EMAIL_TXT_ALIASES = new Set(["SPF", "DMARC", "DKIM"]);

export async function lookupEmailDnsRecord(
  input: unknown,
  options: EmailSecurityOptions = {}
): Promise<VerityResponse<EmailDnsLookupAnswer>> {
  const value = input !== null && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const domain = typeof value.domain === "string" ? value.domain.trim().toLowerCase().replace(/\.$/, "") : "";
  const recordType = typeof value.record_type === "string" ? value.record_type.trim().toUpperCase() : "";
  const normalizedDomain = domainToASCII(domain);
  const retrievedAt = options.now?.() ?? new Date().toISOString();
  const timeoutMs = options.timeoutMs ?? 5_000;
  const labels = normalizedDomain.split(".");
  // DNS owner names for mail-auth records commonly include underscores
  // (for example _dmarc.example.com and selector._domainkey.example.com).
  const validDomain = normalizedDomain.length <= 253 && labels.length >= 2 && labels.every((label) => label.length >= 1 && label.length <= 63 && /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/i.test(label));
  const queryName = recordType === "DMARC" && normalizedDomain && !normalizedDomain.startsWith("_dmarc.")
    ? `_dmarc.${normalizedDomain}`
    : normalizedDomain;
  const queryType = EMAIL_TXT_ALIASES.has(recordType) ? "TXT" : recordType;
  const answer: EmailDnsLookupAnswer = {
    domain: normalizedDomain,
    record_type: recordType,
    dns_type: queryType,
    lookup_ok: false,
    records: [] as unknown[],
    dns_status: "invalid_request"
  };
  const reject = (code: string, message: string): VerityResponse<EmailDnsLookupAnswer> => ({
    intent: "EMAIL_SECURITY",
    verdict: "rejected",
    confidence: 1,
    answer,
    evidence: [],
    uncertainty: [{ code, message }],
    retrieved_at: retrievedAt
  });
  if (!validDomain || (!EMAIL_DNS_TYPES.has(recordType) && !EMAIL_TXT_ALIASES.has(recordType))) {
    return reject("invalid_dns_request", "Provide a valid DNS name and a supported record type (A, AAAA, CAA, CNAME, MX, NAPTR, NS, PTR, SOA, SRV, TXT, TLSA, HTTPS, SPF, DMARC, or DKIM).");
  }
  if (recordType === "DKIM" && !/(?:^|\.)_domainkey\./i.test(normalizedDomain)) {
    return reject("dkim_selector_required", "DKIM lookup requires a selector-specific DNS owner name, such as selector._domainkey.example.com.");
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) {
    return reject("invalid_dns_timeout", "The DNS lookup timeout must be an integer from 1 to 30000 milliseconds.");
  }

  const evidenceFor = (status: "answer" | "no_data" | "nxdomain", records: unknown[]) => normalizeEvidence({
    source_id: `dns:${recordType}:${queryName}:${status}`,
    source_type: "dns",
    title: status === "nxdomain"
      ? `DNS returned NXDOMAIN for ${queryName}`
      : status === "no_data"
        ? `${recordType} lookup returned NOERROR with no records`
        : `${recordType} DNS records for ${queryName}`,
    excerpt: status === "answer"
      ? `${records.length} record(s) returned by the DNS lookup.`
      : status === "nxdomain"
        ? "The lookup completed successfully; the requested DNS name does not exist."
        : "The DNS lookup completed successfully with no records of the requested type.",
    url: `dns://${queryName}?type=${queryType}`,
    retrieved_at: retrievedAt,
    metadata: { record_type: recordType, dns_type: queryType, dns_status: status, record_count: records.length }
  });

  const completed = (
    records: unknown[],
    status: "answer" | "no_data" | "nxdomain"
  ): VerityResponse<EmailDnsLookupAnswer> => {
    const recordExists = records.length > 0;
    const completedAnswer = {
      ...answer,
      lookup_ok: true,
      record_exists: recordExists,
      records,
      dns_status: status
    };
    return {
      intent: "EMAIL_SECURITY",
      verdict: recordExists ? "confirmed" : "not_found",
      confidence: 1,
      answer: completedAnswer,
      evidence: [evidenceFor(status, records)],
      uncertainty: [],
      retrieved_at: retrievedAt
    };
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const resolve = options.resolveImpl ?? dns.resolve;
    const lookup = resolve(queryName, queryType as never) as Promise<unknown>;
    const rawRecords = await Promise.race([
      lookup,
      new Promise<never>((_resolve, rejectLookup) => {
        timer = setTimeout(() => rejectLookup(Object.assign(new Error("DNS lookup timed out"), { code: "ETIMEDOUT" })), timeoutMs);
      })
    ]);
    if (!Array.isArray(rawRecords)) {
      throw Object.assign(new Error("Malformed DNS response"), { code: "INVALID_DNS_RESPONSE" });
    }
    if (queryType === "TXT" && !rawRecords.every((record) =>
      Array.isArray(record) && record.every((part) => typeof part === "string")
    )) {
      throw Object.assign(new Error("Malformed TXT response"), { code: "INVALID_DNS_RESPONSE" });
    }

    // SPF, DMARC, and DKIM are policy records carried in TXT RRsets. A
    // successful TXT query alone does not establish that the requested policy
    // record exists, so filter for its version tag before reporting presence.
    const requestedRecords = EMAIL_TXT_ALIASES.has(recordType)
      ? rawRecords.filter((record) => {
        const value = (record as string[]).join("");
        if (recordType === "SPF") return /^v=spf1(?:\s|$)/i.test(value);
        if (recordType === "DMARC") return /^v=dmarc1(?:;|\s|$)/i.test(value);
        return /^v=dkim1(?:;|\s|$)/i.test(value);
      })
      : rawRecords;
    return requestedRecords.length
      ? completed(requestedRecords, "answer")
      : completed([], "no_data");
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error
      ? String((error as { code?: unknown }).code)
      : "";
    if (code === "ENODATA") return completed([], "no_data");
    // NXDOMAIN is a completed DNS response. It means the name is absent; it
    // does not mean the resolver failed to perform the lookup.
    if (code === "ENOTFOUND" || code === "EAI_NONAME") return completed([], "nxdomain");

    const invalidDnsResponse = code === "INVALID_DNS_RESPONSE";
    const unavailableAnswer = {
      ...answer,
      dns_status: "unavailable" as const
    };
    return {
      intent: "EMAIL_SECURITY",
      verdict: "insufficient_evidence",
      confidence: 0,
      answer: unavailableAnswer,
      evidence: [],
      uncertainty: [{
        code: invalidDnsResponse ? "invalid_dns_response" : "dns_lookup_unavailable",
        message: invalidDnsResponse
          ? "The DNS resolver returned a response that could not be interpreted."
          : "The DNS resolver could not complete the lookup reliably."
      }],
      retrieved_at: retrievedAt
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
async function resolveTxt(resolve: typeof dns.resolve, name: string): Promise<string[]> {
  const records: unknown = await resolve(name, "TXT");
  if (
    !Array.isArray(records) ||
    !records.every((record) => Array.isArray(record) && record.every((part) => typeof part === "string"))
  ) {
    throw Object.assign(new Error("Malformed TXT response"), { code: "INVALID_DNS_RESPONSE" });
  }
  return records.map((record: string[]) => record.join(""));
}

function isValidMxExchange(exchange: string): boolean {
  if (exchange === ".") return true;
  if (exchange.trim() !== exchange || exchange.length === 0) return false;
  const hostname = domainToASCII(exchange.toLowerCase().replace(/\.$/, ""));
  if (!hostname || hostname.length > 253) return false;
  const labels = hostname.split(".");
  return labels.length >= 2 && labels.every((label) =>
    label.length >= 1 &&
    label.length <= 63 &&
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label)
  );
}

async function resolveOptionalTxt(resolve: typeof dns.resolve, name: string): Promise<string[]> {
  try {
    return await resolveTxt(resolve, name);
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error
      ? String((error as { code?: unknown }).code)
      : "";
    // A missing TXT RRset is evidence of absence; resolver outages are not.
    if (code === "ENODATA") return [];
    throw error;
  }
}

export async function checkEmailSecurity(
  domain: string,
  options: EmailSecurityOptions = {}
): Promise<VerityResponse<EmailSecurityAnswer>> {
  const inputDomain = domain.trim().toLowerCase().replace(/\.$/, "");
  const normalizedDomain = domainToASCII(inputDomain);
  const retrievedAt = options.now?.() ?? new Date().toISOString();
  const resolve = options.resolveImpl ?? dns.resolve;

  const labels = normalizedDomain.split(".");
  const validDomain = normalizedDomain.length <= 253 && labels.length >= 2 && labels.every((label) => label.length >= 1 && label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label));

  if (!validDomain || normalizedDomain.includes("@") || normalizedDomain.includes(" ")) {
    return {
      intent: "EMAIL_SECURITY",
      verdict: "rejected",
      confidence: 1,
      answer: { domain: normalizedDomain, mx_records: [], spf_present: false, spf_records: [], dmarc_present: false, dmarc_records: [] },
      evidence: [],
      uncertainty: [{ code: "invalid_domain", message: "A domain name is required, not an email address." }],
      retrieved_at: retrievedAt
    };
  }

  try {
    const [mx, spf, dmarc] = await Promise.all([
      resolve(normalizedDomain, "MX") as Promise<Array<{ exchange: string; priority: number }>>,
      resolveOptionalTxt(resolve, normalizedDomain),
      resolveOptionalTxt(resolve, "_dmarc." + normalizedDomain)
    ]);

    if (
      !Array.isArray(mx) ||
      !mx.every((record) =>
        record !== null &&
        typeof record === "object" &&
        typeof record.exchange === "string" &&
        isValidMxExchange(record.exchange) &&
        Number.isInteger(record.priority) &&
        record.priority >= 0 &&
        record.priority <= 65535 &&
        (record.exchange !== "." || record.priority === 0)
      ) ||
      !Array.isArray(spf) ||
      !spf.every((record) => typeof record === "string") ||
      !Array.isArray(dmarc) ||
      !dmarc.every((record) => typeof record === "string")
    ) {
      return {
        intent: "EMAIL_SECURITY",
        verdict: "insufficient_evidence",
        confidence: 0,
        answer: { domain: normalizedDomain, mx_records: [], spf_present: false, spf_records: [], dmarc_present: false, dmarc_records: [] },
        evidence: [],
        uncertainty: [{
          code: "invalid_dns_response",
          message: "The domain DNS service returned records in an invalid format."
        }],
        retrieved_at: retrievedAt
      };
    }

    const spfRecords = spf.filter((record) => /^v=spf1(?:\s|$)/i.test(record));
    const dmarcRecords = dmarc.filter((record) => /^v=dmarc1(?:[;\s]|$)/i.test(record));
    const dmarcRecord = dmarcRecords[0];
    const policyTags = dmarcRecord?.match(/(?:^|;)\s*p\s*=/gi) ?? [];
    const policyMatch = policyTags.length === 1
      ? dmarcRecord?.match(/(?:^|;)\s*p=(none|quarantine|reject)(?=\s*(?:;|$))/i)
      : undefined;
    const dmarcPolicy = dmarcRecord
      ? (policyMatch?.[1]?.toLowerCase() as EmailSecurityAnswer["dmarc_policy"] ?? "unknown")
      : undefined;

    const answer: EmailSecurityAnswer = {
      domain: normalizedDomain,
      mx_records: mx.map((record) => ({ exchange: record.exchange, priority: record.priority })),
      spf_present: spfRecords.length > 0,
      spf_records: spfRecords,
      dmarc_present: dmarcRecords.length > 0,
      dmarc_records: dmarcRecords,
      ...(dmarcPolicy !== undefined ? { dmarc_policy: dmarcPolicy } : {})
    };

    const issues: Array<{ code: string; message: string }> = [];
    const hasNullMx = answer.mx_records.some((record) => record.exchange.trim() === ".");
    if (answer.mx_records.length === 0) {
      issues.push({ code: "no_mx_records", message: "No MX records were returned for the domain." });
    } else if (hasNullMx && answer.mx_records.length > 1) {
      issues.push({
        code: "null_mx_conflict",
        message: "The domain publishes a null MX record alongside other MX records; this is a conflicting MX configuration."
      });
    } else if (hasNullMx) {
      issues.push({
        code: "null_mx_record",
        message: "The domain publishes a null MX record, indicating that it does not accept email."
      });
    }
    if (!answer.spf_present) issues.push({ code: "spf_missing", message: "No SPF record was found." });
    if (spfRecords.length > 1) issues.push({ code: "spf_multiple_records", message: "Multiple SPF records were found; SPF evaluation may fail until the records are consolidated." });
    if (!answer.dmarc_present) issues.push({ code: "dmarc_missing", message: "No DMARC record was found." });
    if (dmarcRecords.length > 1) issues.push({ code: "dmarc_multiple_records", message: "Multiple DMARC records were found; DMARC evaluation may fail until a single record remains." });
    if (dmarcRecords.length === 1 && dmarcPolicy === "unknown") {
      issues.push({
        code: "dmarc_policy_invalid",
        message: "The DMARC record does not contain a recognized policy value; policy enforcement could not be verified."
      });
    }

    return {
      intent: "EMAIL_SECURITY",
      verdict: issues.length === 0 ? "confirmed" : "uncertain",
      confidence: 1,
      answer,
      evidence: [normalizeEvidence({
        source_id: "dns:email-security:" + normalizedDomain,
        source_type: "dns",
        title: "Email security DNS records for " + normalizedDomain,
        url: "dns://" + normalizedDomain,
        retrieved_at: retrievedAt
      })],
      uncertainty: issues,
      retrieved_at: retrievedAt
    };
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error
      ? String((error as { code?: unknown }).code)
      : "";
    const invalidDnsResponse = code === "INVALID_DNS_RESPONSE";
    return {
      intent: "EMAIL_SECURITY",
      verdict: "insufficient_evidence",
      confidence: 0,
      answer: { domain: normalizedDomain, mx_records: [], spf_present: false, spf_records: [], dmarc_present: false, dmarc_records: [] },
      evidence: [],
      uncertainty: [{
        code: invalidDnsResponse ? "invalid_dns_response" : "dns_lookup_failed",
        message: invalidDnsResponse
          ? "The domain DNS service returned records in an invalid format."
          : "The domain DNS records could not be retrieved because the lookup failed."
      }],
      retrieved_at: retrievedAt
    };
  }
}
