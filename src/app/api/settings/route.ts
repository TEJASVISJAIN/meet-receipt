import { NextResponse, type NextRequest } from "next/server";
import { requireFounder } from "@/lib/require-founder";
import { getSettings, settingsInput, updateSettings } from "@/lib/settings";

export async function GET(request: NextRequest) {
  const founder = await requireFounder(request);
  if (founder instanceof NextResponse) return founder;
  return NextResponse.json(await getSettings());
}

export async function PUT(request: NextRequest) {
  const founder = await requireFounder(request);
  if (founder instanceof NextResponse) return founder;

  const parsed = settingsInput.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid", issues: parsed.error.flatten().fieldErrors }, { status: 400 });
  }
  return NextResponse.json(await updateSettings(parsed.data));
}

/** The settings page posts a plain HTML form here and is redirected back with a status. */
export async function POST(request: NextRequest) {
  const founder = await requireFounder(request);
  if (founder instanceof NextResponse) return founder;

  const form = Object.fromEntries(await request.formData());
  const parsed = settingsInput.safeParse(form);
  const back = new URL("/settings", request.url);
  if (!parsed.success) {
    const [field, messages] = Object.entries(parsed.error.flatten().fieldErrors)[0] ?? ["form", ["Invalid input"]];
    back.searchParams.set("error", `${field}: ${messages?.[0]}`);
  } else {
    await updateSettings(parsed.data);
    back.searchParams.set("saved", "1");
  }
  return NextResponse.redirect(back, 303);
}
