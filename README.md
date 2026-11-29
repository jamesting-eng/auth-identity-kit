# auth-identity-kit

A de-identified, reusable login-gate blueprint. It packages three sign-in paths (password, email OTP, phone OTP), new-user profile completion, first-password setup, contact rebinding with a pre-send occupancy check, password recovery and workbench guide orchestration — together with two full design documents (PRD and architecture) that explain why the final design looks the way it does. Platform boundary: designed and implemented entirely against the WorkBuddy managed cloud platform and deployed on Tencent Cloud EdgeOne; other platforms untested.

## License boundary

**PolyForm Noncommercial 1.0.** Learning, research, teaching and personal projects are allowed; commercial use is prohibited. See [LICENSE](LICENSE).

## What is inside

```
SKILL.md                    English skill (GitHub source)
manifest.yaml               English manifest
README.md                   this file
LICENSE                     PolyForm Noncommercial 1.0 notice
package.py                  builds and validates the publishable zip
scripts/check_auth_gate.py  lightweight guard checker
src/  db/  references/      de-identified source templates, SQL and design docs
dist/auth-identity-kit/         Chinese copy for SkillHub
```

## Replace placeholders

1. Replace every `<PLACEHOLDER>` and `example.com` with values from your own project.
2. Point `@/…` imports at your own alias, or keep the relative paths as-is.
3. Replace `@example/cloud-sdk` with your real client; it must provide `auth.sendOtp / verifyOtp / signUp / signInWithPassword / getUser / getSession` and `database.rpc`.
4. Never re-introduce real product names, accounts, machine paths or personal names. The internal `REDACTION_MAP.md` is a working file and is deliberately excluded from the release package.

## Run the checks

```bash
python -m py_compile package.py
python package.py --self-test
python package.py --verbose
python scripts/check_auth_gate.py <target-project-dir>
```

`package.py` runs five gates before writing anything: frontmatter parse and per-field types, Chinese/English list-count parity, one version in five places, D1-D8 decision ids on both sides, and a redaction scan of the release package. It then re-opens the zip and verifies every member byte for byte against `dist/`.

## Known boundaries

- This login gate was designed and implemented entirely against the WorkBuddy managed cloud platform and deployed on Tencent Cloud EdgeOne. No other platform was tested; migrating the SDK calls, the Origin allow-list, the RPC/DDL layer or the edge proxy will likely fail. Reuse the decision patterns (D1-D8), not a drop-in portable auth service.

## Publishing channels

- **GitHub** — English source at the repository root.
- **SkillHub** — Chinese copy from `dist/auth-identity-kit/`, zipped by `package.py` into `dist/auth-identity-kit-<version>.zip`.
