import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/queryClient";
import { buildReviewPromptSupportPath, REVIEW_PROMPT_REVIEW_URL } from "@/lib/reviewPrompt";
import { useLocation } from "wouter";

export function ReviewPromptBanner() {
  const queryClient = useQueryClient();
  const [, setLocation] = useLocation();
  const [hidden, setHidden] = useState(false);
  const search = window.location.search;
  const preview = import.meta.env.DEV && new URLSearchParams(search).get("testReviewPrompt") === "true";
  const queryKey = [`/api/review-prompt${search}`];
  const { data } = useQuery<{ showPrompt: boolean }>({ queryKey });
  const { mutate } = useMutation({
    mutationFn: (intent: "dismiss" | "defer" | "cta-click") =>
      apiRequest("POST", "/api/review-prompt", { intent }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey }),
  });

  function close(intent: "dismiss" | "defer" | "cta-click") {
    setHidden(true);
    if (!preview) mutate(intent);
  }

  if (!data?.showPrompt || hidden) return null;

  return (
    <Card className="mb-6 border-primary/20 bg-primary/5">
      <CardContent className="flex items-start justify-between gap-3 p-4">
        <div className="space-y-3">
          <p className="text-sm font-semibold">How has Duplicate Guard worked for your store?</p>
          <p className="text-sm text-muted-foreground">
            Share your experience on the Shopify App Store or contact support privately.
          </p>
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            <Button variant="outline" asChild>
              <a href={REVIEW_PROMPT_REVIEW_URL} target="_blank" rel="noopener noreferrer"
                 onClick={() => close("cta-click")}>
                Leave a review<span className="sr-only"> (opens in a new tab)</span>
              </a>
            </Button>
            <Button variant="outline" onClick={() => setLocation(buildReviewPromptSupportPath(search))}>
              Contact support
            </Button>
            <Button variant="ghost" onClick={() => close("defer")}>Maybe later</Button>
          </div>
        </div>
        <Button variant="ghost" size="sm" className="h-8 w-8 shrink-0 p-0"
                onClick={() => close("dismiss")} aria-label="Dismiss review prompt">
          <X className="h-4 w-4" />
        </Button>
      </CardContent>
    </Card>
  );
}
