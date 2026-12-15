// convex/model.ts
// The Claude model used for receipt scanning. Shared by the scanner and the
// daily health check, so the check always tests the model actually in use.
// Models are retired on a schedule:
// https://platform.claude.com/docs/en/about-claude/model-deprecations
export const RECEIPT_MODEL = "claude-sonnet-5-5";
