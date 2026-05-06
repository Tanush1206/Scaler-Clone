#!/usr/bin/env node

import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

const WORKSPACE_ROOT = process.cwd();
const DEFAULT_MODEL = "gemini-2.0-flash-lite";

await loadDotEnv();

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || DEFAULT_MODEL;
const GEMINI_FALLBACK_MODELS = (process.env.GEMINI_FALLBACK_MODELS || "")
  .split(",")
  .map((model) => model.trim())
  .filter(Boolean);
const GEMINI_TIMEOUT_MS = Number(process.env.GEMINI_TIMEOUT_MS || 30000);

const systemPrompt = `
You are a terminal coding agent. You work in a loop using START, THINK, TOOL, OBSERVE, and OUTPUT steps.

Your job is to help the user through natural language instructions, especially generating a Scaler Academy inspired landing page using HTML, CSS, and JavaScript.

Important behavior:
1. Always respond with exactly one valid JSON object and no markdown.
2. Do only one step per response.
3. Use multiple steps. Never create the whole project in a single response.
4. Before writing a Scaler clone, call get_scaler_reference once.
5. Use file tools to produce real files.
6. For a Scaler clone, create a folder named scaler_clone unless the user asks for a different folder.
7. The page must include a header, hero section, and footer.
8. The page should visually resemble the Scaler homepage: premium tech education feel, strong blue/navy palette, modern hero, program chips/cards, callback CTA, and professional footer.
9. Do not copy remote assets. Use CSS shapes, gradients, cards, text logo, and original layout instead.
10. When generating a website with multiple files, prefer write_files so HTML, CSS, and JavaScript are written in one tool call after the folder is created.

Available tools:
1. get_scaler_reference(args: {}) - returns summarized reference details from https://www.scaler.com/.
2. create_folder(args: { "path": "folder_name" }) - creates a folder.
3. write_file(args: { "path": "file_path", "content": "file contents" }) - writes a file.
4. write_files(args: { "files": [{ "path": "file_path", "content": "file contents" }] }) - writes multiple files in one call.
5. read_file(args: { "path": "file_path" }) - reads a file.
6. list_files(args: { "path": "folder_path" }) - lists files in a folder.

JSON format:
{
  "step": "START | THINK | TOOL | OUTPUT",
  "content": "short message",
  "tool_name": "tool name when step is TOOL",
  "tool_args": {}
}

When using write_file, put complete valid file contents in tool_args.content.
When the user asks a question instead of requesting file changes, answer through THINK and OUTPUT without calling unnecessary tools.
`;

function printBanner() {
  console.log("\nScaler Clone CLI Agent");
  console.log("Chat in the terminal. Type /help for commands or /exit to quit.\n");
  console.log(`Active model: ${GEMINI_MODEL}`);
  console.log(`Timeout: ${GEMINI_TIMEOUT_MS}ms\n`);
}

function printHelp() {
  console.log(`
Commands:
  /help    Show this help message
  /exit    Quit the CLI

Try:
  Create a Scaler Academy website clone with header, hero section, and footer.
`);
}

async function loadDotEnv() {
  const envPath = path.join(WORKSPACE_ROOT, ".env");

  try {
    const envFile = await readFile(envPath, "utf8");

    for (const line of envFile.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;

      const equalsIndex = trimmed.indexOf("=");
      if (equalsIndex === -1) continue;

      const key = trimmed.slice(0, equalsIndex).trim();
      const value = trimmed
        .slice(equalsIndex + 1)
        .trim()
        .replace(/^['"]|['"]$/g, "");

      if (key && !process.env[key]) {
        process.env[key] = value;
      }
    }
  } catch {
    // A .env file is optional. The user can also provide environment variables directly.
  }
}

function resolveSafePath(userPath = ".") {
  const resolvedPath = path.resolve(WORKSPACE_ROOT, userPath);
  const relative = path.relative(WORKSPACE_ROOT, resolvedPath);

  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Path is outside the workspace: ${userPath}`);
  }

  return resolvedPath;
}

function extractFirstJsonObject(text) {
  let start = -1;
  let depth = 0;
  let inString = false;
  let isEscaped = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];

    if (start === -1) {
      if (char === "{") {
        start = index;
        depth = 1;
      }
      continue;
    }

    if (inString) {
      if (isEscaped) {
        isEscaped = false;
      } else if (char === "\\") {
        isEscaped = true;
      } else if (char === "\"") {
        inString = false;
      }
      continue;
    }

    if (char === "\"") {
      inString = true;
    } else if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;

      if (depth === 0) {
        return text.slice(start, index + 1);
      }
    }
  }

  return null;
}

function parseJsonFromModel(text) {
  const trimmed = text.trim();
  const withoutFence = trimmed
    .replace(/^```(?:json)?/i, "")
    .replace(/```$/i, "")
    .trim();

  try {
    return JSON.parse(withoutFence);
  } catch (error) {
    const jsonObject = extractFirstJsonObject(withoutFence);

    if (jsonObject) {
      try {
        return JSON.parse(jsonObject);
      } catch {
        throw new Error(`Gemini returned malformed JSON: ${error.message}`);
      }
    }

    throw new Error(`Gemini did not return valid JSON: ${text}`);
  }
}

function normalizeToolArgs(toolArgs) {
  if (!toolArgs) return {};

  if (typeof toolArgs === "string") {
    try {
      return JSON.parse(toolArgs);
    } catch {
      return { path: toolArgs };
    }
  }

  return toolArgs;
}

function isDirectCssRefinementRequest(userInput) {
  const normalized = userInput.toLowerCase();
  const hasExistingClone = existsSync(resolveSafePath("scaler_clone/style.css"));
  const mentionsCss = normalized.includes("style.css") || normalized.includes(" css");
  const mentionsRefineIntent =
    normalized.includes("improve") ||
    normalized.includes("refine") ||
    normalized.includes("enhance") ||
    normalized.includes("polish") ||
    normalized.includes("change the ui") ||
    normalized.includes("ui design") ||
    normalized.includes("alignment") ||
    normalized.includes("professional theme") ||
    normalized.includes("professional") ||
    normalized.includes("theme") ||
    normalized.includes("colors") ||
    normalized.includes("header");
  const mentionsExistingSiteEdit =
    normalized.includes("existing website") ||
    normalized.includes("existing site") ||
    normalized.includes("dont rewrite html") ||
    normalized.includes("do not rewrite html");

  return (
    (hasExistingClone && normalized.includes("only style.css")) ||
    (hasExistingClone && normalized.includes("only css")) ||
    (hasExistingClone && normalized.includes("improve existing")) ||
    (hasExistingClone && normalized.includes("edit style.css")) ||
    (hasExistingClone && normalized.includes("update style.css")) ||
    (hasExistingClone && normalized.includes("refine css")) ||
    (hasExistingClone && mentionsCss && mentionsRefineIntent) ||
    (hasExistingClone && mentionsRefineIntent) ||
    (hasExistingClone && mentionsExistingSiteEdit)
  );
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatFetchError(error) {
  if (error?.name === "AbortError") {
    return `Gemini request timed out after ${GEMINI_TIMEOUT_MS}ms`;
  }

  const causeCode = error?.cause?.code ? ` (${error.cause.code})` : "";
  const causeMessage = error?.cause?.message || error?.message || "Unknown fetch error";
  return `fetch failed${causeCode}: ${causeMessage}`;
}

function parseRetryDelayMs(message = "") {
  const secondsMatch = message.match(/Please retry in\s+([0-9.]+)s/i);
  if (secondsMatch) {
    return Math.ceil(Number(secondsMatch[1]) * 1000);
  }

  const shortSecondsMatch = message.match(/"retryDelay"\s*:\s*"([0-9.]+)s"/i);
  if (shortSecondsMatch) {
    return Math.ceil(Number(shortSecondsMatch[1]) * 1000);
  }

  return null;
}

async function callGeminiModel(model, contents) {
  if (!GEMINI_API_KEY) {
    throw new Error("Missing GEMINI_API_KEY. Add it to a .env file or set it in your terminal.");
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);
  let response;

  try {
    response = await fetch(url, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: systemPrompt }]
        },
        contents,
        generationConfig: {
          temperature: 0.25,
          responseMimeType: "application/json"
        }
      })
    });
  } catch (error) {
    throw new Error(formatFetchError(error));
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Gemini API error ${response.status}: ${errorText}`);
  }

  const data = await response.json();
  const text = data?.candidates?.[0]?.content?.parts?.map((part) => part.text).join("") || "";

  if (!text) {
    throw new Error("Gemini returned an empty response.");
  }

  return parseJsonFromModel(text);
}

function isRetryableGeminiError(error) {
  const message = error.message || "";
  return (
    message.includes("fetch failed") ||
    message.includes("malformed JSON") ||
    message.includes("valid JSON") ||
    message.includes("Gemini API error 429") ||
    message.includes("Gemini API error 500") ||
    message.includes("Gemini API error 502") ||
    message.includes("Gemini API error 503") ||
    message.includes("Gemini API error 504")
  );
}

function getBackoffDelayMs(error, attempt) {
  const retryDelayMs = parseRetryDelayMs(error.message);
  if (retryDelayMs) {
    return retryDelayMs;
  }

  if (error.message?.includes("EAI_AGAIN")) {
    return 5000 * attempt;
  }

  return 3000 * attempt;
}

async function callGemini(contents) {
  return await callGeminiModel(GEMINI_MODEL, contents);
}

async function callGeminiDirect(prompt) {
  const result = await callGemini([
    {
      role: "user",
      parts: [{ text: prompt }]
    }
  ]);

  return result;
}

async function runTool(toolName, rawArgs) {
  const args = normalizeToolArgs(rawArgs);

  switch (toolName) {
    case "get_scaler_reference":
      return {
        source: "https://www.scaler.com/",
        summaryDate: "2026-05-05",
        header: {
          logo: "Scaler",
          nav: ["Program", "Masterclass", "AI Labs", "Alumni", "Resources", "Placement Report"],
          cta: "Request A Callback"
        },
        hero: {
          eyebrow: "The market has already changed",
          headline: "Become the Professional Built for the Next Decade in AI.",
          subheadline:
            "The investment that compounds. Strong technical foundations, AI integrated at every stage, and a curriculum that evolves as the market does.",
          primaryCta: "Book Free Live Class",
          secondaryCta: "Request A Callback",
          programChips: [
            "Modern Software and AI Engineering",
            "Modern Data Science and ML",
            "Advanced AIML with Agentic AI",
            "DevOps, Cloud and AI Platform Engineering"
          ]
        },
        visualStyle: {
          colors: ["deep navy", "Scaler blue", "white", "cool gray", "soft cyan"],
          feel: "premium AI-era technology education, clean cards, confident typography, rounded buttons, subtle gradients",
          layout:
            "sticky header, large dark hero, program chips, stats panel, callback card, and a multi-column footer"
        },
        footer: {
          columns: ["Programs", "Resources", "Company", "Contact"],
          copy: "Scaler Academy style footer with learning programs, career resources, and social links"
        }
      };

    case "create_folder": {
      const target = resolveSafePath(args.path);
      await mkdir(target, { recursive: true });
      return `Created folder: ${args.path}`;
    }

    case "write_file": {
      if (!args.path || typeof args.content !== "string") {
        throw new Error("write_file requires { path, content }.");
      }

      const target = resolveSafePath(args.path);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, args.content, "utf8");
      return `Wrote file: ${args.path}`;
    }

    case "write_files": {
      if (!Array.isArray(args.files) || args.files.length === 0) {
        throw new Error("write_files requires { files: [{ path, content }] }.");
      }

      for (const file of args.files) {
        if (!file?.path || typeof file.content !== "string") {
          throw new Error("Each write_files entry must include { path, content }.");
        }

        const target = resolveSafePath(file.path);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, file.content, "utf8");
      }

      return `Wrote ${args.files.length} files: ${args.files.map((file) => file.path).join(", ")}`;
    }

    case "read_file": {
      const target = resolveSafePath(args.path);
      return await readFile(target, "utf8");
    }

    case "list_files": {
      const target = resolveSafePath(args.path || ".");
      const files = await readdir(target, { withFileTypes: true });
      return files.map((file) => `${file.isDirectory() ? "folder" : "file"}: ${file.name}`);
    }

    default:
      throw new Error(`Tool not available: ${toolName}`);
  }
}

function logAgentStep(step) {
  if (step.step === "TOOL") {
    console.log(`\nTOOL  ${step.tool_name}`);
    return;
  }

  console.log(`\n${step.step}  ${step.content}`);
}

async function runDirectCssRefinement(userInput) {
  const cssPath = resolveSafePath("scaler_clone/style.css");
  const htmlPath = resolveSafePath("scaler_clone/index.html");

  const [existingCss, existingHtml] = await Promise.all([
    readFile(cssPath, "utf8"),
    readFile(htmlPath, "utf8")
  ]);

  console.log("\nSTART  Refining the existing website with a CSS-focused fast path.");
  console.log("THINK  I will keep the HTML structure and ask the model for one improved style.css output.");

  const directPrompt = `
You are improving an existing Scaler-inspired landing page.

User request:
${userInput}

Rules:
1. Return exactly one JSON object and no markdown.
2. You are on a CSS-only fast path.
3. Do not rewrite HTML unless it is absolutely necessary. Prefer styling improvements only.
4. Return this format:
{
  "content": "short summary",
  "css": "full updated CSS file contents"
}
5. Make the design feel more premium and closer to Scaler: better spacing, better hierarchy, richer gradients, cleaner cards, sharper buttons, more polished hero composition, improved mobile behavior.
6. Keep the CSS valid and complete.

Existing HTML:
${existingHtml}

Existing CSS:
${existingCss}
`;

  const directResult = await callGeminiDirect(directPrompt);

  if (!directResult?.css || typeof directResult.css !== "string") {
    throw new Error("Direct CSS refinement did not return a valid css field.");
  }

  console.log("TOOL  write_file");
  await runTool("write_file", {
    path: "scaler_clone/style.css",
    content: directResult.css
  });
  console.log("OBSERVE  Wrote file: scaler_clone/style.css");
  console.log(`OUTPUT  ${directResult.content || "Updated style.css with a more premium design."}`);
}

async function runAgent(userInput) {
  const contents = [
    {
      role: "user",
      parts: [{ text: userInput }]
    }
  ];

  const maxSteps = 20;

  for (let stepCount = 1; stepCount <= maxSteps; stepCount += 1) {
    const agentStep = await callGemini(contents);
    logAgentStep(agentStep);

    contents.push({
      role: "model",
      parts: [{ text: JSON.stringify(agentStep) }]
    });

    if (agentStep.step === "TOOL") {
      try {
        const observation = await runTool(agentStep.tool_name, agentStep.tool_args);
        const observeMessage = {
          step: "OBSERVE",
          content: typeof observation === "string" ? observation : JSON.stringify(observation, null, 2)
        };

        console.log(`OBSERVE  ${observeMessage.content}`);

        contents.push({
          role: "user",
          parts: [{ text: JSON.stringify(observeMessage) }]
        });
      } catch (error) {
        const observeMessage = {
          step: "OBSERVE",
          content: `Tool error: ${error.message}`
        };

        console.log(`OBSERVE  ${observeMessage.content}`);

        contents.push({
          role: "user",
          parts: [{ text: JSON.stringify(observeMessage) }]
        });
      }

      continue;
    }

    if (agentStep.step === "OUTPUT") {
      return;
    }
  }

  console.log("\nOUTPUT  Stopped because the agent reached the max step limit.");
}

async function main() {
  printBanner();

  if (!GEMINI_API_KEY) {
    console.log("GEMINI_API_KEY is not set yet. Add it to .env before running real agent tasks.\n");
  }

  const rl = readline.createInterface({ input, output });

  while (true) {
    let userInput;

    try {
      userInput = (await rl.question("You> ")).trim();
    } catch (error) {
      if (error.code === "ERR_USE_AFTER_CLOSE") break;
      throw error;
    }

    if (!userInput) continue;
    if (userInput === "/exit") break;
    if (userInput === "/help") {
      printHelp();
      continue;
    }

    try {
      if (isDirectCssRefinementRequest(userInput)) {
        await runDirectCssRefinement(userInput);
        continue;
      }

      await runAgent(userInput);
    } catch (error) {
      console.error(`\nAgent error: ${error.message}`);
    }
  }

  rl.close();
  console.log("\nGoodbye.");
}

main();
