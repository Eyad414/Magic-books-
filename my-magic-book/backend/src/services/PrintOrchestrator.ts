import { IOrder } from '../models/Order';
import { IStory } from '../models/Story';
import User from '../models/User';
import {
  buildColoringPrintFiles,
  buildStoryPrintFiles,
  uploadPrintFiles,
  publicProxyUrl,
  PRINT_TRIM_MM,
  PRINT_BLEED_MM,
  PrintUrls,
} from './PrintService';
import { isBookPodConfigured, submitPrintJob } from './BookPodService';

export interface PrintBuildOpts {
  isColoring: boolean;
  /** Print choices for this book; absent = the default for its type. */
  printColor?: 'bw' | 'color';
  sheetType?: 'white110' | 'chromo170';
  lamination?: 'none' | 'flat' | 'matt';
  title: string;
  pageTexts?: string[]; // story interior texts (ignored for coloring)
  // Localized front/back matter (story books only).
  childPhotoPath?: string;
  dedication?: string;
  moral?: string;
  conclusion?: string;
  questions?: string[];
}

/** Build the wraparound cover + interior PDFs for a story and upload them. */
export async function buildPrintFilesForStory(
  story: IStory,
  opts: PrintBuildOpts
): Promise<PrintUrls> {
  const front = story.generatedCover;
  const images = story.generatedImages || [];
  if (!front || images.length === 0) {
    throw new Error('cannot build print files: story is missing generatedCover/Images');
  }
  // The back portrait may legitimately be absent: a build that is OOM-killed
  // uploads every page and dies before it writes page-99. Refusing over it left
  // those orders unable to produce print files at all, over the one image the
  // book can do without — prepareLibraryPrintFiles has always fallen back to
  // the cover for exactly this, and the result is still a proper back panel
  // because the layout draws its own and uses the image only as an inset.
  const back = story.generatedPortrait || front;

  const files = opts.isColoring
    ? await buildColoringPrintFiles({
        title: opts.title,
        childName: story.childName,
        coverPath: front,
        pagePaths: images,
        backPath: back,
      })
    : await buildStoryPrintFiles({
        title: opts.title,
        childName: story.childName,
        coverPath: front,
        backPath: back,
        imagePaths: images,
        pageTexts: opts.pageTexts || images.map(() => ''),
        childPhotoPath: opts.childPhotoPath,
        dedication: opts.dedication,
        moral: opts.moral,
        conclusion: opts.conclusion,
        questions: opts.questions,
        theme: (story as any).theme,
        rtl: ((story as any).language || 'ar') !== 'en',
      });

  return uploadPrintFiles(String(story._id), files);
}

export interface PrintSubmitResult {
  urls: PrintUrls;
  jobId?: string;
  submitted: boolean;
}

/**
 * Builds the print files for a paid order and, if BookPod is configured,
 * submits the print job. If BookPod isn't configured yet, it still builds and
 * uploads the files (so they're ready) and just skips the submission.
 */
/** Print PDFs that are already built and sitting in the bucket. */
export interface ExistingPrintFiles {
  coverPath: string;
  interiorPath: string;
  interiorPages?: number;
}

/**
 * The PrintUrls of files that already exist, so they can be sent as they are.
 * Only the fields BookPod's registration reads are meaningful here (paths, trim,
 * bleed); the cover's measured size is not needed to submit.
 */
function existingPrintUrls(files: ExistingPrintFiles): PrintUrls {
  return {
    coverUrl: publicProxyUrl(files.coverPath),
    interiorUrl: publicProxyUrl(files.interiorPath),
    coverPath: files.coverPath,
    interiorPath: files.interiorPath,
    interiorPages: files.interiorPages || 0,
    trimMm: PRINT_TRIM_MM,
    bleedMm: PRINT_BLEED_MM,
    coverWidthMm: 0,
    coverHeightMm: 0,
    spineMm: 0,
  };
}

export async function printAndSubmitForOrder(
  order: IOrder,
  story: IStory,
  opts: PrintBuildOpts,
  submit = true,
  /**
   * Send these files instead of building new ones. Building a colour story
   * needs ~768MB and the server has 512MB, so on the server this is the only
   * way an order reaches BookPod: its files are built on a workstation
   * (scripts/build-print-local.ts) and attached, and the send reuses them.
   * Rebuilding at send time also risked printing a file nobody had checked.
   */
  existing?: ExistingPrintFiles,
): Promise<PrintSubmitResult> {
  const urls = existing ? existingPrintUrls(existing) : await buildPrintFilesForStory(story, opts);

  if (!submit || !isBookPodConfigured()) {
    console.log(
      `[Print] order ${order._id}: print files built (not submitting — ${submit ? 'BookPod not configured' : 'build-only'}).\n` +
      `        cover:    ${urls.coverUrl}\n` +
      `        interior: ${urls.interiorUrl} (${urls.interiorPages}pp, spine ${urls.spineMm}mm)`
    );
    return { urls, submitted: false };
  }

  const sa = order.shippingAddress;
  const user = await User.findById(order.userId).select('email name').lean();
  const lang = (story as any).language || 'ar';
  const floorNum = sa?.floor ? Number(String(sa.floor).replace(/\D/g, '')) : undefined;

  const res = await submitPrintJob({
    externalId: String(order._id),
    title: opts.title,
    author: 'Magic Fanoos',
    isColoring: opts.isColoring,
    // Per-book print choices; undefined keeps the default for this book type.
    printColor: opts.printColor,
    sheetType: opts.sheetType,
    lamination: opts.lamination,
    readingDirection: lang === 'en' ? 'left' : 'right', // ar/he are RTL
    widthCm: urls.trimMm / 10,
    heightCm: urls.trimMm / 10,
    bleed: urls.bleedMm > 0,
    coverPath: urls.coverPath,
    interiorPath: urls.interiorPath,
    quantity: 1,
    totalPrice: order.totalPrice,
    shipping: {
      method: sa?.deliveryMethod === 'pickup' ? 'pickup' : 'delivery',
      name: sa?.fullName || '',
      phone: sa?.phone || '',
      email: (user as any)?.email || '',
      city: sa?.city,
      street: sa?.street,
      house: sa?.buildingNo,
      floor: Number.isFinite(floorNum) ? floorNum : undefined,
      zipCode: sa?.postalCode,
      notes: sa?.notes || sa?.pickupLocation,
    },
  });

  return { urls, jobId: res.jobId, submitted: true };
}

/**
 * PRO bundle: build + submit the COLORING book as a SECOND BookPod job for the
 * same order. Reads the coloring artifacts (coloringCover/Images/BackCover),
 * uploads under a `<storyId>-coloring` path and submits with a
 * `<orderId>-coloring` external id so it's a distinct print job.
 */
/** Build + upload the coloring book's print files only (no BookPod submit). */
export async function buildColoringPrintForOrder(story: IStory): Promise<PrintUrls> {
  const cover = (story as any).coloringCover as string | undefined;
  const images = ((story as any).coloringImages as string[]) || [];
  const back = (story as any).coloringBackCover as string | undefined;
  if (!cover || images.length === 0) {
    throw new Error('cannot print coloring: story is missing coloringCover/coloringImages');
  }
  const files = await buildColoringPrintFiles({
    title: `${story.childName} — كتاب تلوين`,
    childName: story.childName,
    coverPath: cover,
    pagePaths: images,
    backPath: back || cover,
  });
  return uploadPrintFiles(`${String(story._id)}-coloring`, files);
}

export async function printAndSubmitColoringForOrder(
  order: IOrder,
  story: IStory
): Promise<PrintSubmitResult> {
  const urls = await buildColoringPrintForOrder(story);
  const title = `${story.childName} — كتاب تلوين`;

  if (!isBookPodConfigured()) {
    console.log(`[Print] order ${order._id}: coloring print built (BookPod not configured, not submitting).`);
    return { urls, submitted: false };
  }

  const sa = order.shippingAddress;
  const user = await User.findById(order.userId).select('email name').lean();
  const lang = (story as any).language || 'ar';
  const floorNum = sa?.floor ? Number(String(sa.floor).replace(/\D/g, '')) : undefined;

  const res = await submitPrintJob({
    externalId: `${String(order._id)}-coloring`,
    title,
    author: 'Magic Fanoos',
    isColoring: true,
    readingDirection: lang === 'en' ? 'left' : 'right',
    widthCm: urls.trimMm / 10,
    heightCm: urls.trimMm / 10,
    bleed: urls.bleedMm > 0,
    coverPath: urls.coverPath,
    interiorPath: urls.interiorPath,
    quantity: 1,
    totalPrice: 0,
    shipping: {
      method: sa?.deliveryMethod === 'pickup' ? 'pickup' : 'delivery',
      name: sa?.fullName || '',
      phone: sa?.phone || '',
      email: (user as any)?.email || '',
      city: sa?.city,
      street: sa?.street,
      house: sa?.buildingNo,
      floor: Number.isFinite(floorNum) ? floorNum : undefined,
      zipCode: sa?.postalCode,
      notes: sa?.notes || sa?.pickupLocation,
    },
  });

  return { urls, jobId: res.jobId, submitted: true };
}
