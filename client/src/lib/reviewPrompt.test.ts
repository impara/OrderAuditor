import { describe, expect, it } from "vitest";
import { buildReviewPromptSupportPath, REVIEW_PROMPT_REVIEW_URL } from "./reviewPrompt";

describe("neutral review prompt", () => {
  it("preserves embedded parameters without inferring support sentiment", () => {
    expect(buildReviewPromptSupportPath("?shop=test-shop.myshopify.com&host=abc123&sentiment=negative"))
      .toBe("/support?shop=test-shop.myshopify.com&host=abc123&source=review_prompt&promptVersion=v2");
  });
  it("links directly to Shopify's review form", () => {
    expect(REVIEW_PROMPT_REVIEW_URL).toBe(
      "https://apps.shopify.com/duplicate-guard#modal-show=WriteReviewModal"
    );
  });
});
