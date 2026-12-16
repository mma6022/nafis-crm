/** A failed certificate preflight never uploaded a file or created a contract.
 * This exception is for issuance/send retries only, never signature evidence.
 */
export function isCertificatePreflightRetry(generation: {
  status?: unknown; error_message?: unknown; provider_file_id?: unknown; provider_contract_id?: unknown;
}): boolean {
  // provider_file_upload_failed with no saved file/contract id is the same situation:
  // nothing reached Emzame, so the expert may retry send (or generate-and-reuse) after a filename/title fix.
  return generation.status === "failed" &&
    ["certificate_inactive", "provider_certificate_check_failed", "provider_file_upload_failed"].includes(generationErrorCode(generation.error_message)) &&
    !generation.provider_file_id && !generation.provider_contract_id;
}

/** Delivery recovery is issuance-only, never evidence of sending or signing.
 * A partly uploaded delivery may only resume its existing file and identity.
 * The caller must still verify scope, terms, immutable PDF and concurrency.
 */
export function isInterruptedDeliveryRetry(generation: {
  status?: unknown; error_message?: unknown;
  provider_file_id?: unknown; provider_contract_id?: unknown;
  provider_idempotency_key?: unknown; send_claim_id?: unknown;
}): boolean {
  return generation.status === "failed" &&
    ["stale_send", "provider_timeout", "provider_unavailable", "provider_delivery_failed",
      "provider_contract_send_failed", "provider_auth_failed", "provider_configuration",
      "certificate_inactive", "provider_certificate_check_failed"].includes(generationErrorCode(generation.error_message)) &&
    typeof generation.provider_file_id === "string" && Boolean(generation.provider_file_id.trim()) &&
    typeof generation.provider_idempotency_key === "string" && Boolean(generation.provider_idempotency_key.trim()) &&
    !generation.provider_contract_id && !generation.send_claim_id;
}

/** Stored errors may carry Emzami's own message after the code: "provider_auth_failed: ...". */
export function generationErrorCode(message: unknown): string {
  return String(message ?? "").split(":")[0].trim();
}

/** t1213: a send that failed before any upload (e.g. Emzami login failed) left no file and no contract
 * at Emzami. The same unsent PDF may be reused or resent. Issuance only, never signature evidence.
 */
export function isPreUploadFailureRetry(generation: {
  status?: unknown; error_message?: unknown; provider_file_id?: unknown; provider_contract_id?: unknown;
}): boolean {
  const code = generationErrorCode(generation.error_message);
  return generation.status === "failed" &&
    (code.startsWith("provider_") || code === "certificate_inactive" || code === "stale_send") &&
    !generation.provider_file_id && !generation.provider_contract_id;
}
