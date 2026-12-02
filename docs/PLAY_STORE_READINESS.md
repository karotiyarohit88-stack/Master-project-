# Android / Google Play release readiness

**Status: preparation checklist only. No Android package has been built, signed, uploaded, or published.**

## 1. Decide the Android delivery route

- [ ] Confirm whether the first release is an installable PWA only, a Trusted Web Activity (TWA), or a native Android application.
- [ ] For a web-first app, evaluate Bubblewrap/TWA after the production HTTPS origin, navigation, authentication, and offline behavior are stable.
- [ ] Keep the website and Android package behavior aligned; do not present web-only features as native capabilities.
- [ ] Choose and permanently reserve a reverse-DNS application ID (for example, `com.company.product`) before the first Play upload. The example is not an approved package ID.

## 2. PWA and domain requirements

- [ ] Serve the app and manifest over HTTPS on the final production domain.
- [ ] Verify manifest name, short name, start URL, scope, standalone display, theme/background colors, and icon purpose.
- [ ] Supply production-quality **PNG** launcher icons at 192×192 and 512×512; provide a separately reviewed maskable icon with safe-zone padding. Current repository SVG icons are web assets and do not by themselves complete Play Store artwork requirements.
- [ ] Verify service-worker registration and offline fallback on a real Android device. Ensure API, authentication, private user data, and mutation responses are never cached.
- [ ] Test install prompt behavior and standalone launch in supported Chrome versions.
- [ ] For TWA, host a valid `/.well-known/assetlinks.json` linking the exact package ID and SHA-256 signing-certificate fingerprint. Verify Digital Asset Links after signing.

## 3. Android package and signing

- [ ] Build an Android App Bundle (`.aab`) using a maintained Android toolchain and supported target SDK at release time.
- [ ] Set application ID, version code, user-visible version name, minimum SDK, target SDK, orientation, adaptive icon, splash screen, and backup policy.
- [ ] Use Play App Signing where appropriate; generate and protect the upload key separately.
- [ ] Keep keystores, private keys, passwords, signing properties, service credentials, and Play service-account JSON out of Git, CI logs, app assets, and client-side JavaScript.
- [ ] Store signing material in an approved secret manager with restricted access, documented recovery, and rotation procedures. Never send signing keys through chat.
- [ ] Verify release AAB signature, package identity, version code, and reproducible build metadata before upload.

## 4. Privacy, security, and Data safety

- [ ] Publish a public privacy policy on the final domain and link it in Play Console and inside the app.
- [ ] Create a data inventory covering account email/name, authentication/session identifiers, user-generated content, uploaded media, diagnostics, analytics, device identifiers, and any provider data actually collected.
- [ ] For every data type, document purpose, collection method, whether it is optional/required, sharing recipients/processors, retention period, deletion method, and encryption in transit/at rest.
- [ ] Complete the Play Console Data safety form from verified implementation and SDK behavior—not assumptions or marketing copy.
- [ ] Disclose third-party SDKs, AI/media providers, analytics, crash reporting, and external processors accurately.
- [ ] Provide account deletion and data deletion workflows if users can create accounts; ensure the public deletion route and in-app path meet current Play policy.
- [ ] Define support contact, data retention schedule, incident response, privacy contact, and user-request handling.
- [ ] Verify HTTPS, secure cookies, CSRF protections, authorization boundaries, tenant isolation, and logout/session-expiry behavior in the packaged app.
- [ ] Review permissions. Request only permissions needed for a user-visible feature, at the point they are needed; document camera/microphone/media access clearly.

## 5. Store listing and testing

- [ ] Finalize app title, short/full descriptions, category, contact email, support website, privacy-policy URL, and app icon.
- [ ] Prepare feature graphic, phone screenshots, tablet screenshots where supported, and accurate promotional copy.
- [ ] Complete content rating, target-audience, ads, app-access instructions, and sensitive-permission declarations truthfully.
- [ ] Provide reviewer access instructions without sharing a real Owner account or production secrets; create a restricted test account if required.
- [ ] Run internal testing first, then closed testing and staged rollout according to current Play Console requirements.
- [ ] Test fresh install, upgrade, sign-in/OTP, session expiry, deep links, back navigation, keyboard/viewport resizing, offline state, accessibility, and supported Android versions/devices.
- [ ] Monitor crashes, ANRs, security events, user feedback, and rollout health before increasing rollout percentage.

## 6. Release gates

A release is **not ready** until the package identity, signing, final HTTPS origin, asset links (for TWA), privacy policy, Data safety declarations, account deletion, store assets, and device testing are verified. This document does not authorize production deployment, package signing, Play Console access, paid services, or publication.
