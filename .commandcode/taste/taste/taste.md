# Taste
- Prefers clean JavaScript for click handlers and DOM manipulation when implementing UI features. Confidence: 0.7
- When implementing UI from provided screenshots, match them exactly (layout, white background, subtle shadow, rounded corners); screenshots are the source of truth for styling details. Confidence: 0.8
- Supplies UI features as precise enumerated specs with exact values and behaviors (option lists, slider min/max/default, accent colors, active-state styling, outside-click dismiss, mode-gated visibility) and expects every stated value and behavior implemented verbatim. Confidence: 0.7
- Never hardcode API keys/secrets in code — read them from environment variables (e.g., process.env.SEEDANCE_API_KEY) for authorization headers. Confidence: 0.9
- Deploys backend logic as Vercel serverless functions (api/ directory) when adding backend to the site. Confidence: 0.7
- When implementing external API/engine integrations, wants complete production-ready logic against real services — no placeholder names, mocks, or demo responses ("Do not use any placeholder names for APIs"). Confidence: 0.85
- Expects integration code to be modular with engine/API endpoint constants isolated at the top of the file, so they can point it at their own backend generation server with a one-line change. Confidence: 0.85
- Persists client-side app state in localStorage (generation history, chat threads, sidebar titles) so a page refresh restores everything. Confidence: 0.7
