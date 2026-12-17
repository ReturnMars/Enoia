// Wire values only. This entry point is also used by the browser and Drizzle.
export const V2_CAPABILITIES = [
  "doc_read",
  "doc_write_draft",
  "repo_read",
  "repo_write_worktree",
  "exec_test",
  "review_structured",
  "platform_cli",
] as const;
export const V2_DATA_BOUNDARIES = ["local_only", "org_approved_cloud", "personal_cloud"] as const;
