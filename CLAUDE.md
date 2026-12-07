# Agent Execution Guidelines (ujunhu-portfolio)

## Tech Stack
- Frontend: Next.js (App Router), TypeScript, Tailwind CSS
- AI / RAG: Amazon Bedrock (Claude Haiku), Amazon Titan Embed Text v2, S3 `.npz` vector store
- Infrastructure: Vercel, Terraform, AWS SAM

## Required Verification Commands
Before finishing any task, run and ensure zero errors:
1. `npm run lint` (if defined in `package.json`)
2. `npx tsc --noEmit`
3. `npm run build`

## Strict Guardrails
- Keep edits strictly scoped to `SPEC.md`.
- Never commit `.env`, `.env.local`, API keys, AWS credentials, or `SPEC.md` / `FEEDBACK.md`.
- Never rename existing environment variables or alter Terraform state/backend configs unless explicitly required by `SPEC.md`.
- Never run `git push`, `gh pr create`, or destructive git commands (`reset --hard`, `push --force`).
