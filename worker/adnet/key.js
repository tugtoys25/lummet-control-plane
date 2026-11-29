// The key that encrypts Partner Ads site secrets.
// With ADS_CREDENTIAL_KEK set, Partner Ads uses only that key, so the public lummet-ads Worker never needs the control
// plane's CREDENTIAL_KEK. Without it, behaviour is unchanged (CREDENTIAL_KEK). The control plane and lummet-ads must
// hold the same value. scripts/ads-pipeline.mjs puts it on both.
export function adsKeyEnv(env) {
  if (!env?.ADS_CREDENTIAL_KEK) return env;
  // Only what worker/crypto.js reads. No fallback to the master key.
  return {
    CREDENTIAL_KEK: env.ADS_CREDENTIAL_KEK,
    CREDENTIAL_KEK_PREVIOUS: env.ADS_CREDENTIAL_KEK_PREVIOUS,
    CREDENTIAL_KEK_STRICT: env.CREDENTIAL_KEK_STRICT,
    CREDENTIAL_ENCRYPTION_FORMAT: env.CREDENTIAL_ENCRYPTION_FORMAT
  };
}
