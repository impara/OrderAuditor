export const REVIEW_PROMPT_VERSION = "v2";
export const REVIEW_PROMPT_REVIEW_URL =
  "https://apps.shopify.com/duplicate-guard#modal-show=WriteReviewModal";

export function buildReviewPromptSupportPath(currentSearch: string): string {
  const params = new URLSearchParams(currentSearch);
  params.delete("sentiment");
  params.set("source", "review_prompt");
  params.set("promptVersion", REVIEW_PROMPT_VERSION);
  return `/support?${params}`;
}
