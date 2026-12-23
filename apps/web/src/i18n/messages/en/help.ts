import type { help as reference } from "../tr/help";

export const help: typeof reference = {
  pageTitle: "Help",
  description: "Everything you need to use Tayyar. The addresses in the commands are this server's address.",
  topics: "Topics",
  search: "Search help",
  quickStart: "Quick start",
  quickStartIntro: "New here? Follow these four steps in order.",
  noMatch: "No matching topics.",
  results: "Search results",
  resultsHeading: (count: number, query: string) => `${count} ${count === 1 ? "topic" : "topics"} for “${query}”`,
  tryAnother: "Try another word or browse the topics on the left.",
  previousNext: "Previous and next topic",
  previous: "Previous",
  next: "Next",
};
