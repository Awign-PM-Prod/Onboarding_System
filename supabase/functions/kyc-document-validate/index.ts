import { serve } from "https://deno.land/std@0.224.0/http/server.ts";

const OPENAI_CHAT_COMPLETIONS_URL = "https://api.openai.com/v1/chat/completions";
const DEFAULT_OPENAI_MODEL = "gpt-4o-mini";

const JSON_HEADERS = { "Content-Type": "application/json" };

const KYC_KINDS = ["aadhaar_front", "aadhaar_back", "pan_card", "pf_uan_face_auth", "bank_passbook"] as const;
type KycKind = (typeof KYC_KINDS)[number];

type RequestBody = {
  kind?: string;
  mime_type?: string;
  image_base64?: string;
  expected_aadhaar_number?: string | null;
  expected_pan_number?: string | null;
  expected_uan_number?: string | null;
};

type ValidationResult = {
  expected_kind: KycKind;
  detected_kind: KycKind | "other";
  is_expected_kind: boolean;
  quality_ok: boolean;
  confidence: number;
  warnings: string[];
  extracted: {
    aadhaar_number: string | null;
    pan_number: string | null;
    uan_number: string | null;
    account_number: string | null;
    ifsc_code: string | null;
    full_name: string | null;
  };
  matches: {
    aadhaar_number_match: boolean | null;
    pan_number_match: boolean | null;
    uan_number_match: boolean | null;
  };
};

function json(status: number, payload: Record<string, unknown>) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: JSON_HEADERS,
  });
}

function asKycKind(raw: string): KycKind | null {
  const candidate = String(raw || "").trim();
  return (KYC_KINDS as readonly string[]).includes(candidate)
    ? (candidate as KycKind)
    : null;
}

function parseDetectedKind(raw: string): KycKind | "other" {
  return (KYC_KINDS as readonly string[]).includes(raw) ? (raw as KycKind) : "other";
}

function normalizeDigits(raw: unknown): string {
  return String(raw ?? "").replace(/\D/g, "");
}

function normalizePan(raw: unknown): string {
  return String(raw ?? "")
    .replace(/\s/g, "")
    .toUpperCase();
}

function parseOpenAiJson(rawContent: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(rawContent);
    if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
    return {};
  } catch {
    return {};
  }
}

function toStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => String(item ?? "").trim())
    .filter((item) => Boolean(item));
}

function parseConfidence(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

function kindDisplayName(kind: string): string {
  return kind.replaceAll("_", " ");
}

function buildPrompt(
  kind: KycKind,
  expectedAadhaar: string,
  expectedPan: string,
  expectedUan: string,
): string {
  const commonRules = [
    "You are validating Indian KYC document images for onboarding.",
    "Return JSON only, no markdown.",
    "If text is unreadable/blurry/glare/cropped, include warning.",
    "Never invent values. Use null if unsure.",
    "Allowed detected_kind values: aadhaar_front, aadhaar_back, pan_card, pf_uan_face_auth, bank_passbook, other.",
  ];

  const kindRules =
    kind === "aadhaar_front"
      ? [
          "Expected: Aadhaar FRONT side.",
          "Front usually has holder photo and identity details.",
          "If image looks like Aadhaar back, PAN, or a UAN/EPFO screenshot, set is_expected_kind false and warn.",
        ]
      : kind === "aadhaar_back"
        ? [
            "Expected: Aadhaar BACK side.",
            "Back usually has address block and often QR code area.",
            "If image looks like Aadhaar front, PAN, or a UAN/EPFO screenshot, set is_expected_kind false and warn.",
          ]
        : kind === "pan_card"
          ? [
              "Expected: PAN card image.",
              "If image looks like Aadhaar front/back, a UAN/EPFO screenshot, or a non-PAN doc, set is_expected_kind false and warn.",
            ]
          : kind === "bank_passbook"
            ? [
                "Expected: bank passbook front page, cancelled cheque, or bank statement header.",
                "Read the account holder name exactly as printed (keep prefixes like MR/MRS out of full_name).",
                "Read the bank account number (digits only) into extracted.account_number.",
                "Read the 11-character IFSC code into extracted.ifsc_code.",
                "Do NOT treat Customer ID / CIF, MICR code, phone numbers, or Aadhaar digits as the account number.",
                "If the image is Aadhaar, PAN, or not a bank document, set is_expected_kind false and warn.",
              ]
          : [
              "Expected: PF UAN confirmation screenshot or document photo that clearly shows the Universal Account Number (UAN).",
              "Accept any of these layouts: EPFO member portal, UMANG, UAN generated/activated success popup, face authentication success, UAN card, PF passbook, or similar.",
              "The UAN is exactly 12 digits. It may be a labeled field OR inside a sentence such as: your UAN (102371725469) has been successfully generated and activated.",
              "Do NOT treat Application Transaction Number, masked mobile numbers, timestamps, Aadhaar numbers, or other long digit strings as the UAN.",
              "Put the 12-digit UAN in extracted.uan_number only. Leave it null if you cannot find a UAN.",
              "If the image is Aadhaar, PAN, or has no visible UAN, set is_expected_kind false and warn.",
            ];

  const expectedValues = [
    `Expected Aadhaar number for match check (may be empty): ${expectedAadhaar || "N/A"}`,
    `Expected PAN number for match check (may be empty): ${expectedPan || "N/A"}`,
    `Expected UAN number for match check (may be empty): ${expectedUan || "N/A"}`,
  ];

  const outputSchema = [
    "Output shape:",
    "{",
    '  "detected_kind": "aadhaar_front|aadhaar_back|pan_card|pf_uan_face_auth|bank_passbook|other",',
    '  "is_expected_kind": true|false,',
    '  "quality_ok": true|false,',
    '  "confidence": 0..1,',
    '  "warnings": ["..."],',
    '  "extracted": {',
    '    "aadhaar_number": "12 digits or null",',
    '    "pan_number": "ABCDE1234F or null",',
    '    "uan_number": "12 digits or null",',
    '    "account_number": "bank account digits or null",',
    '    "ifsc_code": "ABCD0123456 or null",',
    '    "full_name": "string or null"',
    "  }",
    "}",
  ];

  return [...commonRules, ...kindRules, ...expectedValues, ...outputSchema].join("\n");
}

function normalizeResult(
  kind: KycKind,
  parsed: Record<string, unknown>,
  expectedAadhaar: string,
  expectedPan: string,
  expectedUan: string,
): ValidationResult {
  const extractedRaw =
    parsed.extracted && typeof parsed.extracted === "object"
      ? (parsed.extracted as Record<string, unknown>)
      : {};
  const extractedAadhaar = normalizeDigits(extractedRaw.aadhaar_number).slice(0, 12) || "";
  const extractedPan = normalizePan(extractedRaw.pan_number).slice(0, 10) || "";
  const extractedUan = normalizeDigits(extractedRaw.uan_number).slice(0, 12) || "";
  const extractedAccount = normalizeDigits(extractedRaw.account_number).slice(0, 18) || "";
  const extractedIfsc = normalizePan(extractedRaw.ifsc_code).slice(0, 11) || "";
  const extractedName = String(extractedRaw.full_name ?? "").trim();

  let detectedKind = parseDetectedKind(String(parsed.detected_kind ?? "").trim());
  if (kind === "pf_uan_face_auth" && extractedUan.length === 12) {
    detectedKind = "pf_uan_face_auth";
  }

  const warnings = toStringArray(parsed.warnings);
  const declaredExpected = Boolean(parsed.is_expected_kind);
  const isExpectedKind =
    (declaredExpected && detectedKind === kind) ||
    (kind === "pf_uan_face_auth" && extractedUan.length === 12);

  if (detectedKind !== kind) {
    warnings.push(
      `Document seems to be ${kindDisplayName(detectedKind)} instead of ${kindDisplayName(kind)}.`,
    );
  }
  if (!parsed.quality_ok) {
    warnings.push("Image quality is low. Please upload a clearer photo.");
  }

  const aadhaarMatch =
    expectedAadhaar && extractedAadhaar
      ? expectedAadhaar === extractedAadhaar
      : null;
  const panMatch = expectedPan && extractedPan ? expectedPan === extractedPan : null;
  const uanMatch =
    expectedUan && extractedUan ? expectedUan === extractedUan : null;

  if (aadhaarMatch === false) {
    warnings.push("Aadhaar number on image does not match the verified Aadhaar number.");
  }
  if (panMatch === false) {
    warnings.push("PAN number on image does not match the verified PAN number.");
  }
  if (uanMatch === false) {
    warnings.push("UAN number on image does not match the PF UAN number entered in the form.");
  }
  if (kind === "pf_uan_face_auth" && expectedUan && !extractedUan) {
    warnings.push(
      "Could not read a 12-digit UAN on this image. Please upload a clearer screenshot that shows your UAN.",
    );
  }

  return {
    expected_kind: kind,
    detected_kind: detectedKind,
    is_expected_kind: isExpectedKind,
    quality_ok: Boolean(parsed.quality_ok),
    confidence: parseConfidence(parsed.confidence),
    warnings: Array.from(new Set(warnings)).slice(0, 6),
    extracted: {
      aadhaar_number: extractedAadhaar || null,
      pan_number: extractedPan || null,
      uan_number: extractedUan || null,
      account_number: extractedAccount || null,
      ifsc_code: extractedIfsc || null,
      full_name: extractedName || null,
    },
    matches: {
      aadhaar_number_match: aadhaarMatch,
      pan_number_match: panMatch,
      uan_number_match: uanMatch,
    },
  };
}

serve(async (req) => {
  console.log("[kyc-document-validate] request received", { method: req.method });
  if (req.method !== "POST") {
    console.warn("[kyc-document-validate] rejected non-POST request");
    return json(405, { error: "Method not allowed" });
  }

  let body: RequestBody = {};
  try {
    body = await req.json();
  } catch {
    console.warn("[kyc-document-validate] invalid JSON body");
    return json(400, { error: "Invalid JSON body" });
  }

  const kind = asKycKind(String(body.kind ?? ""));
  if (!kind) {
    console.warn("[kyc-document-validate] invalid kind", { kind: body.kind ?? null });
    return json(400, {
      error: "kind must be one of aadhaar_front, aadhaar_back, pan_card, pf_uan_face_auth, bank_passbook",
    });
  }

  const mimeType = String(body.mime_type ?? "").trim().toLowerCase();
  if (!mimeType.startsWith("image/")) {
    console.warn("[kyc-document-validate] invalid mime type", { mimeType });
    return json(400, { error: "mime_type must be an image type" });
  }

  const imageBase64 = String(body.image_base64 ?? "").trim();
  if (!imageBase64) {
    console.warn("[kyc-document-validate] missing image payload", { kind, mimeType });
    return json(400, { error: "image_base64 is required" });
  }
  console.log("[kyc-document-validate] input accepted", {
    kind,
    mimeType,
    imageBase64Length: imageBase64.length,
  });

  const apiKey = Deno.env.get("OPENAI_API_KEY") ?? "";
  if (!apiKey) {
    console.error("[kyc-document-validate] OPENAI_API_KEY is missing");
    return json(500, { error: "Missing OPENAI_API_KEY secret" });
  }

  const model = String(Deno.env.get("OPENAI_KYC_MODEL") ?? DEFAULT_OPENAI_MODEL).trim() || DEFAULT_OPENAI_MODEL;
  const expectedAadhaar = normalizeDigits(body.expected_aadhaar_number).slice(0, 12);
  const expectedPan = normalizePan(body.expected_pan_number).slice(0, 10);
  const expectedUan = normalizeDigits(body.expected_uan_number).slice(0, 12);
  const prompt = buildPrompt(kind, expectedAadhaar, expectedPan, expectedUan);
  console.log("[kyc-document-validate] calling OpenAI", {
    model,
    kind,
    hasExpectedAadhaar: Boolean(expectedAadhaar),
    hasExpectedPan: Boolean(expectedPan),
    hasExpectedUan: Boolean(expectedUan),
  });

  let upstreamResponse: Response;
  try {
    upstreamResponse = await fetch(OPENAI_CHAT_COMPLETIONS_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content: "You are a strict KYC document classifier. Always return valid JSON.",
          },
          {
            role: "user",
            content: [
              { type: "text", text: prompt },
              {
                type: "image_url",
                image_url: {
                  url: `data:${mimeType};base64,${imageBase64}`,
                },
              },
            ],
          },
        ],
      }),
    });
  } catch {
    console.error("[kyc-document-validate] failed to reach OpenAI API");
    return json(502, { error: "Failed to reach OpenAI API" });
  }
  console.log("[kyc-document-validate] OpenAI response received", {
    status: upstreamResponse.status,
    ok: upstreamResponse.ok,
  });

  const upstreamRawText = await upstreamResponse.text();
  let upstreamBody: Record<string, unknown> | null = null;
  try {
    upstreamBody = upstreamRawText ? JSON.parse(upstreamRawText) : null;
  } catch {
    upstreamBody = null;
  }

  if (!upstreamResponse.ok) {
    const message =
      String(upstreamBody?.error && typeof upstreamBody.error === "object"
        ? (upstreamBody.error as Record<string, unknown>).message ?? ""
        : "").trim() || `OpenAI request failed (${upstreamResponse.status})`;
    console.error("[kyc-document-validate] OpenAI returned error", {
      status: upstreamResponse.status,
      message,
    });
    return json(502, {
      error: message,
      upstream: upstreamBody ?? upstreamRawText,
    });
  }

  const choice0 =
    Array.isArray(upstreamBody?.choices) && upstreamBody?.choices.length > 0
      ? (upstreamBody.choices[0] as Record<string, unknown>)
      : {};
  const messageObj =
    choice0.message && typeof choice0.message === "object"
      ? (choice0.message as Record<string, unknown>)
      : {};
  const rawContent = String(messageObj.content ?? "").trim();

  if (!rawContent) {
    console.error("[kyc-document-validate] empty content from OpenAI");
    return json(502, { error: "OpenAI returned empty content", upstream: upstreamBody ?? null });
  }

  const parsed = parseOpenAiJson(rawContent);
  const result = normalizeResult(kind, parsed, expectedAadhaar, expectedPan, expectedUan);
  console.log("[kyc-document-validate] validation completed", {
    kind,
    detectedKind: result.detected_kind,
    isExpectedKind: result.is_expected_kind,
    warningCount: result.warnings.length,
    aadhaarMatch: result.matches.aadhaar_number_match,
    panMatch: result.matches.pan_number_match,
    uanMatch: result.matches.uan_number_match,
  });

  return json(200, {
    ok: true,
    result,
    model,
  });
});
