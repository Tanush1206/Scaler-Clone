# Scaler Clone CLI Agent

This is a conversational CLI agent that runs in the terminal, accepts natural language instructions, reasons step by step, calls tools, and writes real HTML/CSS/JS files.

The main use case for this project is:

```text
Clone the Scaler Academy homepage. Include a header, hero section, and footer.
```

## Run

1. Create a `.env` file in this folder:

```env
GEMINI_API_KEY=put_your_gemini_api_key_here
GEMINI_MODEL=gemini-2.0-flash-lite
GEMINI_FALLBACK_MODELS=
GEMINI_TIMEOUT_MS=30000

```

2. Start the CLI:

```bash
npm start
```

3. Type an instruction like:

```text
Create a Scaler Academy website clone with header, hero section, and footer.
```

The agent will loop through `START`, `THINK`, `TOOL`, `OBSERVE`, and `OUTPUT` steps and create files inside `scaler_clone/`.

Open `scaler_clone/index.html` in your browser to see the result.

## Notes

- No npm packages are required. The CLI uses Node's built-in `fetch`, `readline`, and filesystem APIs.
- The agent uses Gemini through the REST API.
- If Gemini returns a temporary `503` high-demand error, the CLI retries and then falls back to lighter models.
- You can also try Google's hosted Gemma model by setting `GEMINI_MODEL=gemma-3-4b-it`, but `gemini-2.0-flash-lite` is usually faster for this CLI.
- The generated page is an educational, Scaler-inspired recreation, not an exact copy of Scaler's production site.
