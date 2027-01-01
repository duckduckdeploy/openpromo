import { eq } from "drizzle-orm";
import sharp from "sharp";
import { db, schema } from "../db";
import { badRequest } from "../lib/errors";

export type Agency = { name: string | null; website: string | null; logo: string | null };

/** The agency an account works as, for the pages its clients see. */
export async function agencyOf(userId: string): Promise<Agency> {
  const { userSettings: s } = schema;
  const [row] = await db.select({ name: s.agencyName, website: s.agencyWebsite, logo: s.agencyLogo }).from(s).where(eq(s.userId, userId)).limit(1);
  return row ?? { name: null, website: null, logo: null };
}

/** Draws an uploaded logo again as a small PNG, so nothing but pixels of it is kept. */
export async function smallLogo(dataUrl: string): Promise<string> {
  const bytes = Buffer.from(/^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl)?.[1] ?? "", "base64");
  const png = bytes.length
    ? await sharp(bytes, { limitInputPixels: 50_000_000 })
        .rotate()
        .resize({ width: 480, height: 144, fit: "inside", withoutEnlargement: true })
        .png()
        .toBuffer()
        .catch(() => null)
    : null;
  if (!png) throw badRequest("Upload the logo as a PNG, JPEG or WebP picture.");
  return `data:image/png;base64,${png.toString("base64")}`;
}
