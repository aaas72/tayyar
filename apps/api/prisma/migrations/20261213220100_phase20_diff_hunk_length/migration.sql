-- Phase 20 (ADR-072 §1): a line comment may span up to 50 lines, and diff_hunk
-- keeps the whole range for the suggestion view; its limit becomes the
-- comment body limit (65 536) instead of 4 096.
ALTER TABLE "review_comments" DROP CONSTRAINT "review_comments_diff_hunk_length";
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_diff_hunk_length" CHECK (length("diff_hunk") <= 65536);
