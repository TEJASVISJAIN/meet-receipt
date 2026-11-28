import { NextResponse, type NextRequest } from "next/server";
import type { z } from "zod";

/** Redirects a plain HTML form post back to its page with ?saved=1 or ?error=<field: message>. */
export function backTo(request: NextRequest, page: string, result: { error?: string } = {}) {
  const url = new URL(page, request.url);
  if (result.error) url.searchParams.set("error", result.error);
  else url.searchParams.set("saved", "1");
  return NextResponse.redirect(url, 303);
}

export function firstIssue(error: z.ZodError): string {
  const [field, messages] = Object.entries(error.flatten().fieldErrors)[0] ?? ["form", ["Invalid input"]];
  return `${field}: ${(messages as string[] | undefined)?.[0] ?? "Invalid input"}`;
}

export async function formFields(request: NextRequest): Promise<Record<string, string>> {
  const fields: Record<string, string> = {};
  for (const [key, value] of await request.formData()) if (typeof value === "string") fields[key] = value;
  return fields;
}
