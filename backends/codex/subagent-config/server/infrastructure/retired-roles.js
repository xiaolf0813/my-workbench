// Recognize shipped prompt bodies, including releases before the Markdown rewrite.
export const retiredRoles = {
  improver: [
    "You are @improver (AgentImprover)",
    "Use when the user reports a completed failure and requests attribution or prevention.",
  ],
  observer: [
    "You are Observer - a visual analysis specialist.",
    "Use when existing images, PDFs or diagrams need extraction, comparison or formal visual review.",
  ],
  spotter: [
    "You are Spotter - a screen capture and visual analysis specialist.",
    "Use when a running surface needs a screenshot, recording or visual assessment.",
  ],
  designer: [
    "Write only a mockup and spec inside the assigned design directory (default `design/`).",
    "Use when a screen, flow or component needs a new layout, visual language or interaction. Do NOT use when implementing application code",
  ],
};
