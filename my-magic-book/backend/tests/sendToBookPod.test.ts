import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';

/**
 * «إرسال إلى BookPod» on an order whose pictures were already drawn.
 *
 * Found 2026-11-29 on a real paid order. Three faults stacked:
 *  1. The send REBUILT the print PDFs. A colour story needs ~768MB and the
 *     server has 512MB, so it refused, every time, on every order since August.
 *  2. That refusal marked the whole order "failed" — and on a failed order the
 *     same button redraws all fifteen pictures (~$0.58) before failing again.
 *  3. The dashboard declared success as soon as the order read "ready", which a
 *     drawn order already is, so it reported ✅ while the send was failing.
 */

const exists = new Set<string>();
vi.mock('../src/services/StorageService', () => ({
  objectExists: vi.fn(async (p: string) => exists.has(p)),
  uploadBuffer: vi.fn(),
  pdfFolderPath: (kind: string, name: string) => `magic-fanoose/${kind}/${name}`,
  copyObject: vi.fn(),
  deleteObject: vi.fn(),
  getFileBuffer: vi.fn(),
  downloadObject: vi.fn(),
  listObjects: vi.fn(async () => []),
  objectUpdatedAt: vi.fn(async () => null),
}));

const { storyArtworkComplete } = await import('../src/services/BookBuilder');

const SID = '6b05f90dcf979ed3a634b9b5';
const page = (id: string, n: number) => `magic-fanoose/generated/${id}/page-${String(n).padStart(2, '0')}.png`;
const storyWith = (id: string, pages: number) => ({
  _id: SID,
  generatedCover: page(id, 0),
  generatedImages: Array.from({ length: pages }, (_, i) => page(id, i + 1)),
}) as any;

describe('is this order\'s artwork already drawn?', () => {
  beforeEach(() => {
    exists.clear();
    for (let i = 0; i <= 13; i++) exists.add(page(SID, i));
  });

  it('yes, when its own cover and thirteen pages are all in the bucket', async () => {
    expect(await storyArtworkComplete(storyWith(SID, 13))).toBe(true);
  });

  it('no, when a page is missing from the bucket', async () => {
    exists.delete(page(SID, 7));
    expect(await storyArtworkComplete(storyWith(SID, 13))).toBe(false);
  });

  it('no, when fewer than thirteen pages were drawn', async () => {
    expect(await storyArtworkComplete(storyWith(SID, 12))).toBe(false);
  });

  it('no, when the pictures belong to ANOTHER story — never print the wrong child', async () => {
    const other = '6a3bbaf645b418d21337de09';
    for (let i = 0; i <= 13; i++) exists.add(page(other, i));
    expect(await storyArtworkComplete(storyWith(other, 13))).toBe(false);
  });
});

describe('the send path', () => {
  const src = (p: string) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

  it('sends the order\'s existing print files instead of rebuilding them', () => {
    const bb = src('src/services/BookBuilder.ts');
    const submit = bb.slice(bb.indexOf('export async function submitOrderToBookPod'));
    expect(submit.slice(0, 2500)).toContain('const existing = await existingPrintFiles(order);');
    expect(submit.slice(0, 2500)).toContain('true, existing || undefined)');
    const orch = src('src/services/PrintOrchestrator.ts');
    expect(orch).toContain('existing ? existingPrintUrls(existing) : await buildPrintFilesForStory(story, opts)');
  });

  it('never marks drawn pictures as failed because a send failed, and never redraws them', () => {
    const ctrl = src('src/controllers/adminController.ts');
    const build = ctrl.slice(ctrl.indexOf('export const buildOrderBook'), ctrl.indexOf('export const getOrderBuildStatus'));
    expect(build).toContain('await storyArtworkComplete(story)');
    expect(build).toMatch(/now\?\.illustrationsStatus === 'ready'\s*\?\s*\{/);
    expect(build).toContain("bookpodStatus: 'send_failed'");
    expect(build).toContain("bookpodStatus: 'sending'");
  });

  it('the dashboard waits for BookPod to accept the job before saying ✅', () => {
    const dash = fs.readFileSync(path.join(__dirname, '../../frontend/src/pages/AdminDashboard.tsx'), 'utf8');
    expect(dash).toContain("mode === 'build' || s.bookpodStatus === 'submitted'");
    expect(dash).toMatch(/ليبدأ الطبع'\), 'send'\);/);
  });
});

describe('the birthday story ends in bed, dressed for bed', () => {
  it('page 13 is night, under the covers, in pyjamas, with no lit candle', async () => {
    const { SCENE_TEMPLATES } = await import('../src/services/sceneTemplates');
    // A real order (#33498749) came back with the child asleep ON the bed in
    // his party jeans, in daylight, beside a burning candle — because the page
    // pinned "the SAME outfit on every page" like every other page does.
    const scene = (SCENE_TEMPLATES as any).my_birthday.pageScenes[12] as string;
    expect(scene).toMatch(/NIGHT/);
    expect(scene).toMatch(/under the covers/);
    expect(scene).toMatch(/PYJAMAS/);
    expect(scene).toMatch(/NO lit candle/);
    expect(scene).not.toMatch(/SAME outfit on every page/);
  });
});

describe('the pirate story never dresses the child in the photo\'s clothes', () => {
  it('every scene scopes the reference photo to the face, and page 13 pins the pirate outfit', async () => {
    const { SCENE_TEMPLATES } = await import('../src/services/sceneTemplates');
    // Order #33498AB4's last page came back in the customer's Real Madrid shirt
    // («Emirates FLY BETTER») because this, the oldest template, never said the
    // photo was for the face only.
    const t: any = (SCENE_TEMPLATES as any).pirate_adventure;
    for (const s of [t.coverScene, t.portraitScene, ...t.pageScenes]) {
      expect(s).toContain("the reference photograph's clothing must be ignored completely");
    }
    expect(t.pageScenes[12]).toMatch(/white shirt, a brown leather waistcoat, a red sash/);
    expect(t.pageScenes[12]).toMatch(/GOLDEN CROWN/);
  });
});
