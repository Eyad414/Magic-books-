import { useState, useEffect, useMemo } from 'react';
import { useAuth } from '../context/AuthContext';
import { seriesBadge, seriesCounts } from '../utils/series';
import { adminApi } from '../api/adminApi';
import { publicApi } from '../api/publicApi';
import { objectPathToUrl, toCardUrl } from '../api/mediaUrl';
import { ChildAvatar } from '../components/admin/ChildAvatar';
import { createPortal } from 'react-dom';
import { OrderPreview } from '../components/admin/OrderPreview';
import { useNavigate, Link } from 'react-router-dom';
import { Images, ShieldAlert, Users, Settings, BookOpen, UserPlus, Eye, Package, Clock, CheckCircle, Trash2, Download, RefreshCw, Mail, User, Phone, Sparkles, AlertCircle, Search, Upload, Ticket, FileText} from 'lucide-react';
import MagicButton from '../components/common/MagicButton';
import Modal from '../components/common/Modal';
import ActionButton from '../components/common/ActionButton';
import StatusBadge from '../components/common/StatusBadge';
import toast from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { findStory } from '../data/stories';
import { SHOWCASE_CARDS, demoOnHomePage, demoOnStoriesPage, isPrivateCard, HOME_TAGS, HOME_CARD_LIMIT, homeTagRank, type DemoVisibility, type HomeTag } from '../data/showcaseCards';
import { localizeName } from '../utils/translit';
import { formatMoney } from '../utils/money';

/**
 * Build failures are thrown by the backend in English (they are aimed at logs).
 * Showing them raw meant an Arabic dashboard displaying "childPhotoUrl is empty
 * — Gemini needs a reference photo." Map the ones we cause on purpose to the
 * dashboard's own language; anything unrecognised still shows verbatim, which
 * is better than hiding a real error behind a generic phrase.
 */
function buildErrorText(raw: string, t: (k: string, d?: any) => string): string {
  const e = (raw || '').toLowerCase();
  if (e.includes('childphotourl is empty')) {
    return t('admin.err_no_child_photo', 'لا توجد صورة للطفل — الرسومات تحتاج صورة مرجعية، والطلب أُنشئ بدونها.');
  }
  if (e.includes('quota') || e.includes('rate limit') || e.includes('429')) {
    return t('admin.err_quota', 'تم تجاوز حصة توليد الصور مؤقتاً — أعد المحاولة بعد قليل.');
  }
  if (e.includes('timeout') || e.includes('etimedout')) {
    return t('admin.err_timeout', 'انتهت مهلة التوليد قبل اكتمال الكتاب — أعد المحاولة.');
  }
  return raw;
}

/**
 * One shared batch panel for both places that send books to BookPod: customer
 * orders and the ready-books library. They pick different things but the
 * decision is identical — which books, and the one address they all ship to,
 * because BookPod bills shipping per order rather than per book.
 */
export interface BatchRow {
  id: string;
  code?: string;
  title: string;
  subtitle?: string;
  detail?: string;
  /** Selected, but not sendable yet — its print file has not been built. */
  blocked?: boolean;
  /** Line art at PRINT_PX: builds in ~70MB, so a small box can still do it. */
  isColoring?: boolean;
  /** The built PDFs, so the book can be read before it is paid to print. */
  coverUrl?: string;
  interiorUrl?: string;
  onUseAddress?: () => void;
}

export interface BatchForm {
  method: 'pickup' | 'delivery';
  name: string;
  phone: string;
  email: string;
  city: string;
  street: string;
  house: string;
  notes: string;
}

export const EMPTY_BATCH_FORM: BatchForm = {
  method: 'pickup', name: '', phone: '', email: '', city: '', street: '', house: '', notes: '',
};

function BatchPrintPanel({
  rows, open, setOpen, form, setForm, busy, onSubmit, onClear, onRemove, onPrepare, onPrepareOne, preparing, prepareDisabledReason, t,
}: {
  rows: BatchRow[];
  open: boolean;
  setOpen: (v: boolean) => void;
  form: BatchForm;
  setForm: (f: BatchForm) => void;
  busy: boolean;
  onSubmit: () => void;
  onClear: () => void;
  onRemove: (id: string) => void;
  /** Optional: build the missing print files for the blocked rows. */
  onPrepare?: () => void;
  /** Prepare ONE book's files, from its own row. */
  onPrepareOne?: (id: string) => void;
  preparing?: boolean;
  prepareDisabledReason?: string;
  t: any;
}) {
  if (rows.length === 0) return null;
  const input = 'px-2.5 py-1.5 rounded-xl bg-white/10 border border-white/15 text-white text-[11px] font-arabic placeholder:text-white/30';
  // A book with no print file cannot be printed, and dropping it quietly would
  // send four of five books with nothing to say which is missing.
  const blocked = rows.filter((r) => r.blocked);
  // Only the full-colour story build is too big for a small box; colouring
  // books are line art and build fine, so they must not be held back by it.
  const blockedNeedingBigBox = blocked.filter((r) => !r.isColoring);
  const prepareBlocked = prepareDisabledReason && blockedNeedingBigBox.length > 0
    ? prepareDisabledReason
    : undefined;
  return (
    <div className="mb-3 rounded-2xl border border-gold-500/40 bg-gold-500/10 p-3 flex flex-wrap items-center gap-3">
      <Package className="w-5 h-5 text-gold-400 shrink-0" />
      <p className="font-arabic text-sm text-white/90 flex-1 min-w-[12rem]">
        {t('admin.batch_selected', 'تم اختيار {{n}} كتاب — تُرسل في طلب طباعة واحد بشحنة واحدة', { n: rows.length })}
      </p>
      <button
        onClick={() => setOpen(true)}
        className="px-4 py-2 rounded-xl bg-gold-500 hover:bg-gold-400 text-dark-900 font-arabic font-bold text-sm transition-colors"
      >
        {t('admin.batch_send', 'إرسال للطباعة')}
      </button>
      <button
        onClick={onClear}
        className="px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-white/70 font-arabic text-sm transition-colors"
      >
        {t('admin.batch_clear', 'إلغاء التحديد')}
      </button>

      {open && (
        <div className="w-full mt-1 pt-3 border-t border-gold-500/20">
          {/* What is actually in this batch. Ticking scrolls the cards out of
              view, and picking an address next to nothing but a count is how
              the wrong book gets printed. */}
          <div className="mb-3 space-y-1.5">
            {rows.map((r) => (
              <div key={r.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-black/20 border border-white/10 px-2.5 py-1.5">
                {r.code && <span className="font-mono text-[11px] text-gold-500/90">#{r.code}</span>}
                <span className="font-arabic text-xs text-white font-bold">{r.title}</span>
                {r.subtitle && <span className="font-arabic text-[11px] text-white/50">{r.subtitle}</span>}
                <span className={`font-arabic text-[11px] flex-1 min-w-[8rem] truncate ${r.blocked ? 'text-amber-300/90' : 'text-white/40'}`} dir="auto">{r.detail || ''}</span>
                {r.blocked && onPrepareOne && (
                  <button
                    type="button"
                    onClick={() => onPrepareOne(r.id)}
                    disabled={!!preparing}
                    title={(!r.isColoring && prepareDisabledReason) || t('admin.batch_prepare_one_help', 'جهّز ملف الطباعة لهذا الكتاب وحده') as string}
                    className={`px-2 py-1 rounded-lg font-arabic text-[11px] font-bold transition-colors disabled:opacity-40 ${
                      !r.isColoring && prepareDisabledReason
                        ? 'bg-white/10 text-white/60 hover:bg-white/20'
                        : 'bg-gold-500 hover:bg-gold-400 text-dark-900'
                    }`}
                  >
                    {preparing ? '…' : t('admin.batch_prepare_one', 'جهّز')}
                  </button>
                )}
                {/* Look at the actual file before paying to print it. The
                    dedication page went missing for months precisely because
                    nobody could see the book without opening the printer's
                    portal. */}
                {r.coverUrl && (
                  <a
                    href={r.coverUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={t('admin.batch_view_cover_help', 'افتح ملف الغلاف كما سيُطبع') as string}
                    className="px-2 py-1 rounded-lg bg-white/5 hover:bg-white/15 text-white/70 font-arabic text-[11px] transition-colors"
                  >
                    👁 {t('admin.batch_view_cover', 'الغلاف')}
                  </a>
                )}
                {r.interiorUrl && (
                  <a
                    href={r.interiorUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={t('admin.batch_view_interior_help', 'افتح الصفحات الداخلية كما ستُطبع') as string}
                    className="px-2 py-1 rounded-lg bg-white/5 hover:bg-white/15 text-white/70 font-arabic text-[11px] transition-colors"
                  >
                    👁 {t('admin.batch_view_interior', 'الداخلية')}
                  </a>
                )}
                {r.onUseAddress && (
                  <button
                    type="button"
                    onClick={r.onUseAddress}
                    className="px-2 py-1 rounded-lg bg-white/5 hover:bg-white/15 text-white/70 font-arabic text-[11px] transition-colors"
                  >
                    {t('admin.batch_use_address', 'استعمل عنوانه')}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onRemove(r.id)}
                  title={t('admin.batch_remove', 'أزِلْه من الطلب') as string}
                  className="px-1.5 text-white/35 hover:text-red-400 transition-colors"
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
          <p className="font-arabic text-xs text-white/60 mb-2">
            {t('admin.batch_ship_note', 'المطبعة تقبل عنواناً واحداً للطلب الواحد — كل الكتب فوق تُشحن لنفس المكان. استلمها ووزّعها على الزبائن، أو اضغط «استعمل عنوانه» لتشحنها لعنوان أحدهم.')}
          </p>
          <div className="flex gap-2 mb-2">
            {(['pickup', 'delivery'] as const).map((m) => (
              <button
                key={m}
                onClick={() => setForm({ ...form, method: m })}
                className={`px-3 py-1.5 rounded-xl font-arabic text-xs font-bold transition-colors ${
                  form.method === m ? 'bg-gold-500 text-dark-900' : 'bg-white/5 text-white/60 hover:bg-white/10'
                }`}
              >
                {m === 'pickup' ? t('admin.batch_pickup', '🏭 استلام من المطبعة') : t('admin.batch_delivery', '🚚 توصيل لعنوان واحد')}
              </button>
            ))}
          </div>
          <div className="grid gap-1.5 sm:grid-cols-3 mb-2">
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder={t('admin.batch_name', 'اسم المستلم *') as string} className={input} />
            <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder={t('admin.batch_phone', 'رقم الهاتف *') as string} className={input} />
            <input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder={t('admin.batch_email', 'الإيميل (اختياري)') as string} className={input} />
            {form.method === 'delivery' && (
              <>
                <input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} placeholder={t('admin.batch_city', 'المدينة *') as string} className={input} />
                <input value={form.street} onChange={(e) => setForm({ ...form, street: e.target.value })} placeholder={t('admin.batch_street', 'الشارع *') as string} className={input} />
                <input value={form.house} onChange={(e) => setForm({ ...form, house: e.target.value })} placeholder={t('admin.batch_house', 'رقم البيت') as string} className={input} />
              </>
            )}
            <input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder={t('admin.batch_notes', 'ملاحظة للمطبعة (اختياري)') as string} className={`${input} sm:col-span-2`} />
          </div>
          {blocked.length > 0 && (
            <div className="mb-2 px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-400/30 flex flex-wrap items-center gap-2">
              <p className="font-arabic text-amber-200 text-xs flex-1 min-w-[12rem]">
                {t('admin.batch_blocked', '{{n}} من المختارة ملف طباعتها غير جاهز، فما بتنطبع. جهّزها أولاً أو شيلها من الطلب.', { n: blocked.length })}
              </p>
              {onPrepare && (
                <button
                  type="button"
                  onClick={onPrepare}
                  disabled={!!preparing}
                  title={prepareBlocked || undefined}
                  className={`px-2.5 py-1 rounded-lg font-arabic text-[11px] font-bold transition-colors disabled:opacity-40 ${
                    prepareBlocked ? 'bg-white/10 text-white/60 hover:bg-white/20' : 'bg-gold-500 hover:bg-gold-400 text-dark-900'
                  }`}
                >
                  {preparing
                    ? t('admin.batch_preparing', 'جارٍ التجهيز...')
                    : t('admin.batch_prepare', 'جهّز ملفات الطباعة ({{n}})', { n: blocked.length })}
                </button>
              )}
              <button
                type="button"
                onClick={() => blocked.forEach((r) => onRemove(r.id))}
                className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white/80 font-arabic text-[11px] transition-colors"
              >
                {t('admin.batch_drop_unready', 'شيل غير الجاهزة')}
              </button>
            </div>
          )}
          <div className="flex items-center gap-2">
            <button
              onClick={onSubmit}
              disabled={busy || blocked.length > 0}
              title={blocked.length > 0 ? (t('admin.batch_blocked_hint', 'كل كتاب في الطلب لازم يكون ملف طباعته جاهزاً') as string) : undefined}
              className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 disabled:cursor-not-allowed text-dark-900 font-arabic font-bold text-sm transition-colors"
            >
              {busy ? t('admin.batch_sending_short', 'جاري الإرسال...') : t('admin.batch_confirm_btn', 'تأكيد الإرسال — {{n}} كتاب', { n: rows.length })}
            </button>
            <button onClick={() => setOpen(false)} className="px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-white/60 font-arabic text-xs transition-colors">
              {t('common.cancel', 'إلغاء')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Where an order has actually got to, and the one thing to do next.
 *
 * An order card offers up to nine buttons of equal weight — view, build,
 * preview, preview print, send to BookPod, send digital, re-render, confirm
 * payment, save files — and nothing on the card said which of them was the
 * right one right now. You had to already know the pipeline to use the screen,
 * and the expensive button (BookPod costs real money) sits in the middle of
 * the row looking exactly like the free ones.
 *
 * This reads the stage off fields the card already has and says it out loud.
 * It is deliberately display-only: it changes no button, no handler and no
 * disabled rule, so nothing here can send anything anywhere.
 */
function orderStage(o: any): number {
  if (o.bookpodJobId) return 4;                                       // at the printer
  if (o.printInteriorUrl || o.printCoverUrl) return 3;                // print files ready
  if (o.illustrationsStatus === 'ready') return 2;                    // artwork done
  if (o.paymentStatus === 'paid') return 1;                           // paid, nothing made yet
  return 0;                                                            // money still open
}

function OrderStageRail({ order, t }: { order: any; t: any }) {
  const step = orderStage(order);
  const steps = [
    t('admin.stage_paid', 'مدفوع'),
    t('admin.stage_art', 'الرسوم جاهزة'),
    t('admin.stage_files', 'ملفات الطباعة'),
    t('admin.stage_sent', 'في المطبعة'),
  ];

  // Names the button to press, using its own label, so the hint and the
  // control can't drift apart in the owner's head.
  const NEXT: Record<number, string | null> = {
    0: order.paymentMethod === 'cash'
      ? t('admin.stage_next_cash', 'بانتظار الدفع عند التسليم')
      : t('admin.stage_next_pay', 'اضغط «تأكيد الدفع»'),
    1: t('admin.stage_next_build', 'اضغط «بناء الكتاب للمراجعة»'),
    2: t('admin.stage_next_files', 'اضغط «إعادة تجهيز الملفات» (مجاني)'),
    3: t('admin.stage_next_send', 'راجع الطباعة، ثم «إرسال إلى BookPod»'),
    4: null,
  };
  const next = NEXT[step];

  return (
    <div className="mb-3 p-2.5 rounded-2xl bg-dark-900/40 border border-white/5">
      <div className="flex items-center gap-1">
        {steps.map((label, i) => {
          // `step` is how many stages are COMPLETE, so index `step` is the
          // one still outstanding — the dot worth pointing at. Writing this as
          // step === i + 1 put the marker on an already-finished stage, where
          // `done` won the ternary and the amber never showed at all.
          const done = step > i;
          const here = step === i;
          return (
            <div key={label} className="flex-1 min-w-0">
              <div className="flex items-center gap-1">
                <span
                  className={`shrink-0 w-2 h-2 rounded-full transition-colors ${
                    done ? 'bg-emerald-400' : here ? 'bg-amber-400 animate-pulse' : 'bg-white/15'
                  }`}
                />
                {i < steps.length - 1 && (
                  <span className={`h-px flex-1 ${done ? 'bg-emerald-400/40' : 'bg-white/10'}`} />
                )}
              </div>
              <p
                className={`font-arabic text-[9px] mt-1 truncate ${
                  done ? 'text-emerald-300' : here ? 'text-amber-300 font-bold' : 'text-white/25'
                }`}
              >
                {label}
              </p>
            </div>
          );
        })}
      </div>
      {next ? (
        <p className="font-arabic text-white/55 text-[11px] mt-1.5 pt-1.5 border-t border-white/5">
          <span className="text-amber-300 font-bold">{t('admin.stage_next', 'الخطوة التالية')}:</span> {next}
        </p>
      ) : (
        <p className="font-arabic text-emerald-300 text-[11px] mt-1.5 pt-1.5 border-t border-white/5 font-bold">
          {t('admin.stage_done', 'أُرسل إلى المطبعة — لا شيء مطلوب منك')}
        </p>
      )}
    </div>
  );
}

export default function AdminDashboard() {
  const { t, i18n } = useTranslation();
  const { user, isAuthenticated, isLoading } = useAuth();
  const navigate = useNavigate();

  const [tab, setTab] = useState<'team' | 'pricing' | 'coupons' | 'stories' | 'orders' | 'showcase' | 'messages' | 'customers' | 'visitors'>('orders');
  const [team, setTeam] = useState<any[]>([]);
  const [orders, setOrders] = useState<any[]>([]);
  const [messages, setMessages] = useState<any[]>([]);
  // Every story ever generated — powers the "ready books" tab.
  const [allStories, setAllStories] = useState<any[]>([]);
  const [storiesLoading, setStoriesLoading] = useState(false);
  // Live build progress per order id, driven by polling the background build.
  const [buildProgress, setBuildProgress] = useState<Record<string, { pct: number; stage: string }>>({});
  const [settings, setSettings] = useState<any>(null);
  // Customer profile modal (opened from a message).
  const [customer, setCustomer] = useState<any>(null);
  const [customerLoading, setCustomerLoading] = useState(false);
  
  // New Admin Form
  const [adminForm, setAdminForm] = useState({ name: '', email: '', password: '' });
  const [isAddingAdmin, setIsAddingAdmin] = useState(false);

  // Story Editor — separate draft state so we never corrupt settings while editing
  const [editingStory, setEditingStory] = useState<number | null>(null);
  // Finding one story in twenty-seven, and seeing which are not live yet.
  const [storySearch, setStorySearch] = useState('');
  const [storyFilter, setStoryFilter] = useState<'all' | 'ready' | 'draft'>('all');
  const [draftPages, setDraftPages] = useState<{ text: string; imageSrc: string }[]>([]);

  // The order whose print files are open for review, if any. Looking at what
  // is about to be printed should not require downloading it first.
  const [previewOrder, setPreviewOrder] = useState<{ order: any; tab: 'pages' | 'interior' } | null>(null);

  // Which theme id is currently generating AI preview photos (for the spinner).
  const [generatingThemeId, setGeneratingThemeId] = useState<string | null>(null);
  // Which order id is currently being built/sent to print (for the spinner).
  const [buildingOrderId, setBuildingOrderId] = useState<string | null>(null);
  // Which order id is currently re-rendering its print files (for the spinner).
  const [rerenderingOrderId, setRerenderingOrderId] = useState<string | null>(null);
  // Orders ticked for ONE shared BookPod print order. BookPod bills shipping per
  // order, not per book, so a batch collected in one delivery costs one shipment.
  const [batchIds, setBatchIds] = useState<string[]>([]);
  // The same batching for الكتب الجاهزة. A library book has no order to hang a
  // print URL on, so readiness is looked up in the bucket by story id.
  const [bookBatchIds, setBookBatchIds] = useState<string[]>([]);
  const [bookBatchOpen, setBookBatchOpen] = useState(false);
  const [bookBatchBusy, setBookBatchBusy] = useState(false);
  const [bookBatchForm, setBookBatchForm] = useState<BatchForm>(EMPTY_BATCH_FORM);
  const [printReady, setPrintReady] = useState<Record<string, boolean>>({});
  const [preparing, setPreparing] = useState(false);
  // What the SERVER says about its own capacity, so the button is honest about
  // why it cannot run rather than failing on click.
  const [canBuildPrint, setCanBuildPrint] = useState<{ ok: boolean; limitMb?: number; needMb?: number } | null>(null);
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchForm, setBatchForm] = useState({
    method: 'pickup' as 'pickup' | 'delivery',
    name: '', phone: '', email: '', city: '', street: '', house: '', notes: '',
  });
  // Which order's child gender is currently being toggled (boy/girl pill).
  const [genderUpdatingId, setGenderUpdatingId] = useState<string | null>(null);
  // Which order's Pro coloring book is currently rebuilding/sending (spinner).
  const [coloringBusyId, setColoringBusyId] = useState<string | null>(null);
  // Which order is currently being BUILT (generate + prepare, no BookPod send).
  const [buildOnlyId, setBuildOnlyId] = useState<string | null>(null);
  // Orders already built this session — their Build button stays "done" (locked)
  // so it can't be clicked again by accident.
  const [builtOrderIds, setBuiltOrderIds] = useState<Set<string>>(new Set());

  // Admin: build the book + print files and send to BookPod. Generates ~15
  // images (costs money), so confirm first. markPaid fulfils cash/COD orders.
  /**
   * Follow a background build to completion. The build no longer runs inside the
   * HTTP request (it was being killed mid-flight and surfacing as a CORS error),
   * so we poll its status and drive the progress bar from it.
   */
  const pollBuild = (orderId: string, toastId: string, successMsg: string, mode: 'send' | 'build' = 'build'): Promise<void> =>
    new Promise((resolve) => {
      const started = Date.now();
      const handle: { id: number | undefined } = { id: undefined };
      const stop = () => {
        if (handle.id) window.clearTimeout(handle.id);
        setBuildProgress((prev) => { const next = { ...prev }; delete next[orderId]; return next; });
      };
      const tick = async () => {
        try {
          const s = await adminApi.buildStatus(orderId);
          setBuildProgress((prev) => ({ ...prev, [orderId]: { pct: s.progress || 0, stage: s.stage || '' } }));
          // A run is over when it says so (progress 100), not when the pictures
          // happen to be ready: an order whose pictures were drawn days ago is
          // "ready" before the send has even started, and this used to report
          // success while the send was failing in the background.
          const sending = mode === 'send' && s.bookpodStatus === 'sending';
          const failed = s.status === 'failed'
            || String(s.stage || '').startsWith('فشل')
            || (mode === 'send' && s.bookpodStatus === 'send_failed');
          if (failed && !sending) {
            toast.error(s.error || t('admin.send_failed', 'فشل الإرسال للطباعة'), { id: toastId, duration: 12000 });
            stop(); await fetchOrders(); resolve(); return;
          }
          const done = (s.progress ?? 0) >= 100 && s.status === 'ready' && !sending;
          if (done && (mode === 'build' || s.bookpodStatus === 'submitted')) {
            toast.success(successMsg, { id: toastId });
            stop(); await fetchOrders(); resolve(); return;
          }
        } catch { /* transient network blip — keep polling */ }
        if (Date.now() - started > 20 * 60 * 1000) {
          toast.error(t('admin.build_timeout', 'انتهت مهلة المتابعة — حدّث الصفحة لمعرفة الحالة'), { id: toastId });
          stop(); resolve(); return;
        }
        handle.id = window.setTimeout(tick, 3000);
      };
      handle.id = window.setTimeout(tick, 1200);
    });

  const [confirmingPayId, setConfirmingPayId] = useState<string | null>(null);

  /**
   * Record that a card payment arrived. Separate from "Send to BookPod" on
   * purpose: that one also marks the order paid, but it immediately spends
   * money on generation and a print run, which is not what confirming a payment
   * should do. This only records the money; building stays a separate decision.
   */
  const handleConfirmPayment = async (order: any) => {
    if (confirmingPayId) return;
    const amount = `${order.totalPrice} ${order.currency === 'ILS' ? '₪' : order.currency}`;
    if (!window.confirm(t('admin.confirm_payment_ask', 'تأكيد أن الزبون دفع {{amount}} لهذا الطلب؟ لن يتم بناء الكتاب أو إرساله للطباعة الآن.', { amount }))) return;
    setConfirmingPayId(order._id);
    const toastId = toast.loading(t('admin.confirming_payment', 'جاري تأكيد الدفع...'));
    try {
      const res = await adminApi.confirmOrderPayment(order._id);
      if (res.success) {
        toast.success(
          res.alreadyPaid
            ? t('admin.already_paid', 'هذا الطلب مدفوع بالفعل')
            : t('admin.payment_confirmed', 'تم تأكيد الدفع ✅ الطلب جاهز للبناء'),
          { id: toastId },
        );
        await fetchOrders();
      } else {
        toast.error(res.message || t('admin.confirm_payment_failed', 'تعذّر تأكيد الدفع'), { id: toastId });
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err.message || t('admin.confirm_payment_failed', 'تعذّر تأكيد الدفع'), { id: toastId });
    } finally {
      setConfirmingPayId(null);
    }
  };

  const handleSendToBookPod = async (order: any) => {
    if (buildingOrderId) return;
    const already = order.illustrationsStatus === 'ready';
    const msg = already
      ? t('admin.confirm_resend', 'إعادة إرسال هذا الطلب إلى BookPod للطباعة؟')
      : t('admin.confirm_build', 'بناء الكتاب وإرساله إلى BookPod؟ سيتم توليد صور الكتاب (تكلفة على واجهة الذكاء الاصطناعي).');
    if (!window.confirm(msg)) return;
    setBuildingOrderId(order._id);
    const toastId = toast.loading(t('admin.sending_to_print', 'جاري بناء الكتاب وإرساله للطباعة... (قد يستغرق عدة دقائق)'));
    try {
      const res = await adminApi.buildOrder(order._id, { markPaid: true });
      if (res.success) {
        setBuildProgress((prev) => ({ ...prev, [order._id]: { pct: 0, stage: '' } }));
        await pollBuild(order._id, toastId, t('admin.sent_to_bookpod', 'أُرسل الكتاب إلى BookPod ✅ — ادفع الطلب هناك ليبدأ الطبع'), 'send');
      } else {
        toast.error(res.message || t('admin.send_failed', 'فشل الإرسال للطباعة'), { id: toastId });
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err.message || t('admin.send_failed', 'فشل الإرسال للطباعة'), { id: toastId });
    } finally {
      setBuildingOrderId(null);
    }
  };

  // An order can join a batch once its PDFs exist and it has not already been
  // sent — the batch reuses those files rather than rebuilding them.
  const canBatch = (order: any) => !!(order.printCoverUrl && order.printInteriorUrl) && !order.bookpodJobId;

  const toggleBatch = (id: string) =>
    setBatchIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const submitBatch = async () => {
    const { method, name, phone, city, street } = batchForm;
    if (!name.trim() || !phone.trim()) {
      toast.error(t('admin.batch_needs_contact', 'الاسم ورقم الهاتف مطلوبان'));
      return;
    }
    if (method === 'delivery' && (!city.trim() || !street.trim())) {
      toast.error(t('admin.batch_needs_address', 'المدينة والشارع مطلوبان للتوصيل'));
      return;
    }
    // Real books, really printed, really billed — and once BookPod has them
    // there is no undo on this side.
    if (!window.confirm(
      t('admin.batch_confirm', 'إرسال {{n}} كتاب إلى BookPod في طلب طباعة واحد؟ هذه طباعة حقيقية ومدفوعة.', { n: batchIds.length })
    )) return;

    setBatchBusy(true);
    const toastId = toast.loading(t('admin.batch_sending', 'جاري الإرسال إلى BookPod...'));
    try {
      const res = await adminApi.bulkPrintOrders({
        orderIds: batchIds,
        shipping: {
          method,
          name: name.trim(),
          phone: phone.trim(),
          email: batchForm.email.trim() || undefined,
          ...(method === 'delivery'
            ? { city: city.trim(), street: street.trim(), house: batchForm.house.trim() || '1' }
            : {}),
          notes: batchForm.notes.trim() || undefined,
        },
      });
      if (res?.success) {
        toast.success(
          t('admin.batch_sent', 'تم إرسال {{n}} كتاب في طلب واحد ✅ (#{{job}})', { n: res.books?.length ?? batchIds.length, job: res.jobId }),
          { id: toastId, duration: 10000 }
        );
        setBatchIds([]);
        setBatchOpen(false);
        fetchOrders();
        loadPrintJobs();
      } else {
        toast.error(res?.message || t('admin.batch_failed', 'فشل الإرسال إلى BookPod'), { id: toastId, duration: 9000 });
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err.message || t('admin.batch_failed', 'فشل الإرسال إلى BookPod'), { id: toastId, duration: 9000 });
    } finally {
      setBatchBusy(false);
    }
  };

  /** What the server needs to identify a library book — a story, or the
   *  artwork of a showcase book that has no story document. */
  const bookPick = (key: string) => {
    const b: any = allBooks.find((x: any) => x.printKey === key);
    if (b?.storyId) return { printKey: key, storyId: b.storyId };
    return {
      printKey: key,
      themeId: b?.theme,
      childName: b?.childName,
      childGender: b?.childGender,
      language: i18n.language,
      isColoring: !!b?.isColoring,
      coverPath: b?.cover,
      backPath: b?.back,
      imagePaths: b?.images || [],
    };
  };

  /** Prepare one book from its own row — same call, one item. */
  const prepareOneBookFile = (id: string) => prepareBatchFiles([id]);

  const prepareBatchFiles = async (only?: string[]) => {
    const missing = (only ?? bookBatchIds).filter((id) => !printReady[id]);
    if (!missing.length) return;
    // Say why, on screen. The reason used to live in a title attribute, which
    // never appears on a phone — so the button just looked broken.
    const needsBigBox = missing.some((id) => !allBooks.find((b: any) => b.printKey === id)?.isColoring);
    if (canBuildPrint && !canBuildPrint.ok && needsBigBox) {
      toast.error(
        t('admin.batch_prepare_blocked', 'الخادم الحالي ({{limit}}MB) لا تكفيه ذاكرته لبناء ملف طباعة — يحتاج ~{{need}}MB. جهّزها من الجهاز أو ارفع حجم الخادم.', { limit: canBuildPrint.limitMb ?? '؟', need: canBuildPrint.needMb ?? 768 }),
        { duration: 12000 }
      );
      return;
    }
    setPreparing(true);
    const toastId = toast.loading(
      t('admin.batch_preparing_toast', 'جارٍ تجهيز ملفات {{n}} كتاب... (دقيقة تقريباً للكتاب)', { n: missing.length })
    );
    try {
      const res = await adminApi.prepareBooksPrint(missing.map(bookPick));
      if (res?.success) {
        const done: string[] = res.prepared || [];
        setPrintReady((prev) => {
          const next = { ...prev };
          done.forEach((k) => { next[k] = true; });
          return next;
        });
        const failed = res.failed || [];
        if (failed.length) {
          toast.error(
            t('admin.batch_prepared_partial', 'جهّزت {{n}} — وفشل {{m}}: {{why}}', {
              n: done.length, m: failed.length, why: failed.map((f: any) => f.message).join('، ').slice(0, 160),
            }),
            { id: toastId, duration: 12000 }
          );
        } else {
          toast.success(t('admin.batch_prepared', 'جهّزت ملفات {{n}} كتاب ✅', { n: done.length }), { id: toastId });
        }
      } else {
        toast.error(res?.message || t('admin.batch_prepare_failed', 'تعذّر تجهيز الملفات'), { id: toastId, duration: 12000 });
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err.message || t('admin.batch_prepare_failed', 'تعذّر تجهيز الملفات'), { id: toastId, duration: 12000 });
    } finally {
      setPreparing(false);
    }
  };

  const toggleBookBatch = (id: string) =>
    setBookBatchIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const submitBookBatch = async () => {
    const { method, name, phone, city, street } = bookBatchForm;
    if (!name.trim() || !phone.trim()) {
      toast.error(t('admin.batch_needs_contact', 'الاسم ورقم الهاتف مطلوبان'));
      return;
    }
    if (method === 'delivery' && (!city.trim() || !street.trim())) {
      toast.error(t('admin.batch_needs_address', 'المدينة والشارع مطلوبان للتوصيل'));
      return;
    }
    if (!window.confirm(
      t('admin.batch_confirm', 'إرسال {{n}} كتاب إلى BookPod في طلب طباعة واحد؟ هذه طباعة حقيقية ومدفوعة.', { n: bookBatchIds.length })
    )) return;

    setBookBatchBusy(true);
    const toastId = toast.loading(t('admin.batch_sending', 'جاري الإرسال إلى BookPod...'));
    try {
      const res = await adminApi.bulkPrintBooks({
        books: bookBatchIds.map((key) => {
          const b = allBooks.find((x: any) => x.printKey === key);
          return {
            printKey: key,
            // A real story is looked up server-side; a showcase book has no
            // document, so it is described by theme + name instead.
            ...(b?.storyId ? { storyId: b.storyId } : {
              themeId: b?.theme,
              childName: b?.childName,
              childGender: b?.childGender,
              language: i18n.language,
              isColoring: !!b?.isColoring,
            }),
          };
        }),
        shipping: {
          method,
          name: name.trim(),
          phone: phone.trim(),
          email: bookBatchForm.email.trim() || undefined,
          ...(method === 'delivery'
            ? { city: city.trim(), street: street.trim(), house: bookBatchForm.house.trim() || '1' }
            : {}),
          notes: bookBatchForm.notes.trim() || undefined,
        },
      });
      if (res?.success) {
        toast.success(
          t('admin.batch_sent', 'تم إرسال {{n}} كتاب في طلب واحد ✅ (#{{job}})', { n: res.books?.length ?? bookBatchIds.length, job: res.jobId }),
          { id: toastId, duration: 10000 }
        );
        setBookBatchIds([]);
        setBookBatchOpen(false);
        loadPrintJobs();
      } else {
        toast.error(res?.message || t('admin.batch_failed', 'فشل الإرسال إلى BookPod'), { id: toastId, duration: 9000 });
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err.message || t('admin.batch_failed', 'فشل الإرسال إلى BookPod'), { id: toastId, duration: 9000 });
    } finally {
      setBookBatchBusy(false);
    }
  };

  // Admin: BUILD the book (generate images + prepare print files) WITHOUT
  // submitting to BookPod — so it can be reviewed before the billable send.
  const handleBuildOnly = async (order: any) => {
    if (buildOnlyId || buildingOrderId) return;
    const already = order.illustrationsStatus === 'ready';
    const msg = already
      ? t('admin.confirm_rebuild_files', 'الكتاب مبني بالفعل. أعد تجهيز ملفات الطباعة للمراجعة؟ (مجاني)')
      : t('admin.confirm_build_only', 'بناء الكتاب للمراجعة (توليد الصور + تجهيز الملفات) بدون الإرسال إلى BookPod؟ (تكلفة توليد على واجهة الذكاء الاصطناعي)');
    if (!window.confirm(msg)) return;
    setBuildOnlyId(order._id);
    const toastId = toast.loading(t('admin.building_only', 'جاري بناء الكتاب للمراجعة... (قد يستغرق عدة دقائق)'));
    try {
      const res = await adminApi.buildOrder(order._id, { markPaid: true, buildOnly: true });
      if (res.success) {
        setBuildProgress((prev) => ({ ...prev, [order._id]: { pct: 0, stage: '' } }));
        await pollBuild(order._id, toastId, t('admin.built_for_review', 'تم بناء الكتاب ✅ راجعه ثم أرسله إلى BookPod'));
        setBuiltOrderIds((prev) => new Set(prev).add(order._id));
      } else {
        toast.error(res.message || t('admin.build_failed', 'فشل بناء الكتاب'), { id: toastId });
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err.message || t('admin.build_failed', 'فشل بناء الكتاب'), { id: toastId });
    } finally {
      setBuildOnlyId(null);
    }
  };

  // Admin: rebuild the print PDFs from the order's already-generated images.
  // Free (no AI cost) and never re-submits to BookPod — used to bring an older
  // order up to the current print layout.
  const handleReRenderFiles = async (order: any) => {
    if (rerenderingOrderId || buildingOrderId) return;
    if (!window.confirm(t('admin.confirm_rerender', 'إعادة تجهيز ملفات الطباعة بالتصميم الجديد؟ (مجاني — بدون توليد صور جديدة)'))) return;
    setRerenderingOrderId(order._id);
    const toastId = toast.loading(t('admin.rerendering', 'جاري إعادة تجهيز ملفات الطباعة...'));
    try {
      const res = await adminApi.reRenderOrderFiles(order._id);
      if (res.success) {
        toast.success(t('admin.rerendered', 'تم تحديث ملفات الطباعة بالتصميم الجديد ✅'), { id: toastId });
        setOrders((prev) => prev.map((o) => (o._id === order._id ? { ...o, ...res.order, storyId: o.storyId } : o)));
      } else {
        toast.error(res.message || t('admin.rerender_failed', 'فشل إعادة التجهيز'), { id: toastId });
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err.message || t('admin.rerender_failed', 'فشل إعادة التجهيز'), { id: toastId });
    } finally {
      setRerenderingOrderId(null);
    }
  };

  // Flip the child's stored gender (boy⇄girl) on the linked story, then the admin
  // re-renders to update the book text. Fixes an order saved with the wrong
  // gender (the wizard defaults to male) when the name isn't auto-detected.
  const handleToggleGender = async (order: any) => {
    const storyId = order.storyId?._id;
    if (!storyId || genderUpdatingId) return;
    const next = order.storyId?.childGender === 'female' ? 'male' : 'female';
    setGenderUpdatingId(order._id);
    try {
      await adminApi.updateStory(storyId, { childGender: next });
      setOrders((prev) => prev.map((o) => (o._id === order._id ? { ...o, storyId: { ...o.storyId, childGender: next } } : o)));
      toast.success(
        (next === 'female'
          ? t('admin.gender_set_girl', 'تم التعيين: بنت 👧')
          : t('admin.gender_set_boy', 'تم التعيين: ولد 👦')) +
          ' — ' + t('admin.gender_rerender_hint', 'أعِد تجهيز الملفات لتحديث الكتاب')
      );
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err.message || t('admin.gender_failed', 'فشل تغيير الجنس'));
    } finally {
      setGenderUpdatingId(null);
    }
  };

  // Pro bundle: rebuild the coloring book's print files (free — no generation).
  const handleReRenderColoring = async (order: any) => {
    if (coloringBusyId) return;
    if (!window.confirm(t('admin.confirm_rerender', 'إعادة تجهيز ملفات الطباعة بالتصميم الجديد؟ (مجاني — بدون توليد صور جديدة)'))) return;
    setColoringBusyId(order._id);
    const toastId = toast.loading(t('admin.coloring_rerendering', 'جاري إعادة تجهيز كتاب التلوين...'));
    try {
      const res = await adminApi.reRenderOrderColoring(order._id);
      if (res.success) {
        toast.success(t('admin.rerendered', 'تم تحديث ملفات الطباعة بالتصميم الجديد ✅'), { id: toastId });
        setOrders((prev) => prev.map((o) => (o._id === order._id ? { ...o, ...res.order, storyId: o.storyId } : o)));
      } else {
        toast.error(res.message || t('admin.rerender_failed', 'فشل إعادة التجهيز'), { id: toastId });
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err.message || t('admin.rerender_failed', 'فشل إعادة التجهيز'), { id: toastId });
    } finally {
      setColoringBusyId(null);
    }
  };

  // Pro bundle: submit the coloring book to BookPod (a separate, billable print job).
  const handleSubmitColoring = async (order: any) => {
    if (coloringBusyId) return;
    if (!window.confirm(t('admin.confirm_submit_coloring', 'إرسال كتاب التلوين إلى BookPod للطباعة؟ (طباعة حقيقية ومدفوعة — كتاب إضافي)'))) return;
    setColoringBusyId(order._id);
    const toastId = toast.loading(t('admin.coloring_sending', 'جاري إرسال كتاب التلوين إلى BookPod...'));
    try {
      const res = await adminApi.submitOrderColoring(order._id);
      if (res.success) {
        toast.success(t('admin.coloring_sent', 'تم إرسال كتاب التلوين إلى BookPod ✅'), { id: toastId });
        setOrders((prev) => prev.map((o) => (o._id === order._id ? { ...o, ...res.order, storyId: o.storyId } : o)));
      } else {
        toast.error(res.message || t('admin.send_failed', 'فشل الإرسال للطباعة'), { id: toastId });
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err.message || t('admin.send_failed', 'فشل الإرسال للطباعة'), { id: toastId });
    } finally {
      setColoringBusyId(null);
    }
  };

  // Admin-only: download the print-ready files (cover + interior PDFs) so they
  // can be archived or sent to a print shop manually.
  const submitReadyBook = async () => {
    if (!sendBook) return;
    const { childName, fullName, phone } = sendForm;
    if (!childName.trim() || !fullName.trim() || !phone.trim()) {
      toast.error(t('admin.send_needs_fields', 'اسم الطفل واسم المستلم ورقم الهاتف مطلوبة'));
      return;
    }
    if (!window.confirm(t('admin.send_confirm', 'إرسال هذا الكتاب إلى BookPod للطباعة؟ هذه طباعة حقيقية ومدفوعة.'))) return;

    setSendBusy(true);
    const toastId = toast.loading(t('admin.import_sending', 'جاري الإرسال إلى BookPod...'));
    try {
      const res = await adminApi.sendReadyThemeBook({
        theme: sendBook.id,
        childName: childName.trim(),
        // Only send a choice that was actually made; the server keeps the
        // default for this book type when a field is absent.
        ...(sendForm.printColor ? { printColor: sendForm.printColor } : {}),
        ...(sendForm.sheetType ? { sheetType: sendForm.sheetType } : {}),
        ...(sendForm.lamination ? { lamination: sendForm.lamination } : {}),
        shipping: { fullName: fullName.trim(), phone: phone.trim(), deliveryMethod: 'pickup', pickupLocation: 'القدس' },
      });
      if (res?.success) {
        toast.success(`${t('admin.sent_to_bookpod_ok', 'تم الإرسال إلى BookPod للطباعة ✅')}${res.jobId ? ` (#${res.jobId})` : ''}`, { id: toastId, duration: 8000 });
        setSendBook(null);
        loadPrintJobs();
      } else {
        toast.error(res?.message || t('admin.send_failed', 'فشل الإرسال إلى BookPod'), { id: toastId });
        loadPrintJobs();
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err.message || t('admin.send_failed', 'فشل الإرسال إلى BookPod'), { id: toastId });
      // A failure is logged server-side now, so the panel can show it.
      loadPrintJobs();
    } finally {
      setSendBusy(false);
    }
  };

  // Visitors have their own page now, and their own fetch: opening it should
  // not depend on having opened the customers tab first.
  // Which window the visitors page is showing. A preset covers the usual
  // question; the two dates answer "how many came the day I posted the reel",
  // which a rolling window cannot.
  const [visitDays, setVisitDays] = useState(7);
  const [visitFrom, setVisitFrom] = useState('');
  const [visitTo, setVisitTo] = useState('');

  useEffect(() => {
    if (tab !== 'visitors') return;
    // A half-typed range would query nonsense, so only send both or neither.
    const bothDates = visitFrom && visitTo;
    setVisits(null);
    adminApi.getVisits(visitDays, bothDates ? visitFrom : undefined, bothDates ? visitTo : undefined)
      .then((r) => { if (r.success) { setVisits(r.visits); setVisitWeek(r.week || []); setBehaviour(r.behaviour || null); setOwnerExcluded(r.ownerExcluded || 0); } })
      .catch(() => setVisits([]));
  }, [tab, visitDays, visitFrom, visitTo]);

  useEffect(() => {
    if (tab !== 'customers') return;
    loadCustomers();
    const id = setInterval(loadCustomers, 30_000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  // The print log is where the pay button lives, and nothing ever filled it in
  // on its own: it was loaded only as a side effect of sending a book, paying,
  // or running the readiness check by hand. So opening this tab showed no jobs
  // at all and no way to pay one — the button existed in the code and never on
  // the screen. Every other tab loads what it needs when it opens; this one now
  // does too.
  useEffect(() => {
    if (tab !== 'pricing') return;
    publicApi.getStats()
      .then((r) => { if (r?.counted) setLiveStats(r.counted); })
      .catch(() => { /* the fields still work; they just show — */ });
  }, [tab]);



  // The messenger refreshes itself while it is open — a reply that arrives
  // while the owner is looking at the inbox should appear there, not on the
  // next manual reload.
  useEffect(() => {
    if (tab !== 'messages') return;
    loadConversations();
    if (!customers) loadCustomers();
    const id = setInterval(loadConversations, 20_000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const loadCustomers = async () => {
    try {
      adminApi.getVisits(1)
        .then((r) => { if (r.success) { setVisits(r.visits); setVisitWeek(r.week || []); setBehaviour(r.behaviour || null); setOwnerExcluded(r.ownerExcluded || 0); } })
        .catch(() => { /* the list is extra */ });
      const res = await adminApi.getCustomers();
      if (res.success) setCustomers(res);
      adminApi.getMessageCounts()
        .then((r) => { if (r?.success) setMsgCounts(r.byUser || {}); })
        .catch(() => { /* the badge is extra */ });
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'تعذّر جلب قائمة العملاء');
    }
  };

  const loadPrintJobs = async () => {
    try {
      // Ask the printer first: a stored status is only true for as long as
      // nobody at BookPod touches the job.
      await adminApi.refreshPrintJobs().catch(() => { /* stale is better than nothing */ });
      // The whole log, not the first page of it: the list below can now show
      // everything, and 200 is the endpoint's own ceiling.
      const res = await adminApi.getPrintJobs(200);
      if (res.success) setPrintJobs(res.jobs);
    } catch { /* the log is informational; a failure here changes nothing */ }
  };

  const loadReadiness = async () => {
    if (readinessBusy) return;
    setReadinessBusy(true);
    const toastId = toast.loading(t('admin.readiness_checking', 'جاري فحص الكتب في المخزن...'));
    try {
      const res = await adminApi.getPrintReadiness();
      if (res.success) {
        setReadiness(res);
        loadPrintJobs();
        toast.success(
          t('admin.readiness_done', '{{ready}} من {{total}} كتاب جاهز للإرسال', { ready: res.readyCount, total: res.total }),
          { id: toastId },
        );
      } else {
        toast.error(res.message || 'فشل الفحص', { id: toastId });
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err.message || 'فشل الفحص', { id: toastId });
    } finally {
      setReadinessBusy(false);
    }
  };

  const handleSaveFolder = async (order: any, kind: 'story' | 'coloring' = 'story') => {
    // Rebuild the link from the stored object path so old localhost-based URLs
    // (built before RENDER_EXTERNAL_URL) still resolve against the live API.
    // `download=1` makes the API stream the bytes instead of redirecting to a
    // signed Google Storage URL. The redirect is invisible to <img>, but fetch()
    // follows it and GCS answers without a CORS header — which is exactly how
    // this button failed with "تعذّر تحميل الملفات".
    const fixUrl = (url?: string): string | undefined => {
      if (!url) return url;
      try {
        const u = new URL(url, window.location.origin);
        const p = u.searchParams.get('path');
        const base = p ? objectPathToUrl(p) : url;
        return `${base}${base.includes('?') ? '&' : '?'}download=1`;
      } catch { return url; }
    };
    const isColoring = kind === 'coloring';
    const coverUrl = isColoring ? order.coloringPrintCoverUrl : order.printCoverUrl;
    const interiorUrl = isColoring ? order.coloringPrintInteriorUrl : order.printInteriorUrl;
    const suffix = isColoring ? '-coloring' : '';
    const files = [
      { url: fixUrl(coverUrl), name: `order-${order._id.slice(-8)}${suffix}-cover.pdf` },
      { url: fixUrl(interiorUrl), name: `order-${order._id.slice(-8)}${suffix}-interior.pdf` },
    ].filter((f): f is { url: string; name: string } => !!f.url);
    if (files.length === 0) {
      toast.error(t('admin.no_files_yet', 'لا توجد ملفات بعد — أرسل الطلب للطباعة أولاً'));
      return;
    }

    // The files live on the API host, not on this one, and the browser IGNORES
    // the `download` attribute across origins — so the old version opened two
    // tabs at once instead of saving, and the popup blocker stopped them. To
    // the owner that looked like a dead button.
    //
    // Fetching the bytes first and saving from a blob keeps it a real download,
    // and doing them one at a time avoids the blocker entirely.
    const toastId = toast.loading(t('admin.saving_files', 'جارٍ تحميل الملفات…'));
    let saved = 0;
    for (const f of files) {
      try {
        const res = await fetch(f.url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const href = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = href;
        a.download = f.name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(href);
        saved++;
      } catch (err: any) {
        console.error('[saveFolder]', f.name, err?.message || err);
      }
    }

    // Say what actually happened. "Saved" over a file that never downloaded is
    // how the owner ends up at the printer without an interior.
    if (saved === files.length) {
      toast.success(t('admin.saved_files', 'تم تحميل {{n}} ملف ✅', { n: saved }), { id: toastId });
    } else if (saved > 0) {
      toast.error(t('admin.saved_files_partial', 'تم تحميل {{n}} من {{m}} — أعد المحاولة', { n: saved, m: files.length }), { id: toastId, duration: 7000 });
    } else {
      toast.error(t('admin.saved_files_failed', 'تعذّر تحميل الملفات'), { id: toastId, duration: 7000 });
    }
  };

  const handleGeneratePhotoreal = async (themeId: string) => {
    setGeneratingThemeId(themeId);
    const toastId = toast.loading(t('admin.gen_photoreal_toast'));
    try {
      const res = await adminApi.generateThemePhotoreal(themeId);
      if (res.success) {
        toast.success(`تم (نمط واقعي) ✨ — ${res.swaps} تبديل، التكلفة ~$${res.estimatedCostUsd ?? 0}`, { id: toastId });
        setSettings((prev: any) => {
          if (!prev) return prev;
          const themes = prev.themes.map((th: any) =>
            th.id === themeId
              ? { ...th, generatedImages: res.generatedImages, generatedPortrait: res.generatedPortrait, generatedCover: res.generatedCover, previewStyle: 'photoreal' }
              : th
          );
          return { ...prev, themes };
        });
      } else {
        toast.error(res.message || 'فشل التوليد', { id: toastId });
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err.message || 'فشل التوليد', { id: toastId });
    } finally {
      setGeneratingThemeId(null);
    }
  };

  /**
   * Build the colouring version of a story. There is nothing to author: the
   * scenes are the story's own, drawn as line art, so this is one confirm and
   * one wait.
   */
  const handleGenerateColoringFor = async (theme: any) => {
    if (!window.confirm(t('admin.coloring_cost_confirm', 'سيتم توليد ١٨ صورة (~$0.70). هل تريد المتابعة؟'))) return;
    setGeneratingThemeId(theme.id);
    const toastId = toast.loading('🖍️ ' + t('admin.generating', 'جاري التوليد...'));
    try {
      const res = await adminApi.generateThemeColoring(theme.id, {});
      if (res.success) {
        toast.success(
          t('admin.coloring_done', 'تم توليد كتاب التلوين — {{n}} صورة، بتكلفة ~${{c}}.', {
            n: res.imageCount ?? 0, c: res.estimatedCostUsd ?? '0',
          }),
          { id: toastId, duration: 8000 },
        );
        setSettings((prev: any) => ({
          ...prev,
          themes: prev.themes.map((th: any) => th.id === theme.id
            ? { ...th, coloringCover: res.coloringCover, coloringImages: res.coloringImages, coloringBackCover: res.coloringBackCover }
            : th),
        }));
      } else {
        toast.error(res.message || t('admin.coloring_failed', 'فشل توليد كتاب التلوين'), { id: toastId });
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err.message || t('admin.coloring_failed', 'فشل توليد كتاب التلوين'), { id: toastId });
    } finally {
      setGeneratingThemeId(null);
    }
  };

  const handleGenerateTheme = async (themeId: string, force = false) => {
    setGeneratingThemeId(themeId);
    const toastId = toast.loading(t('admin.gen_images_toast'));
    try {
      const res = await adminApi.generateThemeIllustrations(themeId, { force });
      if (res.success) {
        const costMsg = res.cached
          ? 'تم تحميل الصور المحفوظة'
          : `تم توليد ${res.imageCount ?? ''} صورة ✨ (التكلفة ~$${res.estimatedCostUsd ?? '0'})`;
        toast.success(costMsg, { id: toastId });
        // Reflect the new images in local settings so the ✓ badge shows.
        setSettings((prev: any) => {
          if (!prev) return prev;
          const themes = prev.themes.map((th: any) =>
            th.id === themeId
              ? { ...th, generatedImages: res.generatedImages, generatedPortrait: res.generatedPortrait }
              : th
          );
          return { ...prev, themes };
        });
      } else {
        toast.error(res.message || 'فشل التوليد', { id: toastId });
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err.message || 'فشل التوليد', { id: toastId });
    } finally {
      setGeneratingThemeId(null);
    }
  };

  // ── Import a finished book PDF and re-impose it onto a chosen trim ───────
  // For books the owner already has as a file. Rights are the owner's call —
  // the panel says so — because nothing here can check them.
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importTrim, setImportTrim] = useState({ w: 150, h: 220 });
  const [importBusy, setImportBusy] = useState(false);
  const [importResult, setImportResult] = useState<any>(null);
  const [importSend, setImportSend] = useState({
    name: '', phone: '', qty: 1,
    // Print choices for this submission; empty = BookPod's default for the book.
    printColor: '', sheetType: '', lamination: '',
  });
  const [importSending, setImportSending] = useState(false);
  const [importJob, setImportJob] = useState<any>(null);
  // A designed cover for an imported book: the importer's "cover" is page 1 of
  // the supplied PDF, which for a manuscript exported from Word is body text.
  const [importCover, setImportCover] = useState<any>(null);
  const [importCoverBusy, setImportCoverBusy] = useState(false);
  const [importSubject, setImportSubject] = useState('');
  // The name printed on the cover and sent to the printer. It used to be the
  // PDF's filename, so a book uploaded as "scan_001.pdf" was called scan_001
  // on its own cover.
  const [importTitle, setImportTitle] = useState('');
  // With a designed cover the book's first page is KEPT — the new cover wraps
  // around the book rather than replacing a page of it. Ticked, page 1 is
  // dropped instead, for a file whose first page is its old cover.
  const [importDropFirst, setImportDropFirst] = useState(false);
  const [importAuthor, setImportAuthor] = useState('');

  // Real print job, real money — separate from importing, which is free and
  // repeatable, and gated behind its own confirmation.
  const handleDesignImportedCover = async () => {
    if (!importResult?.interiorPages) return;
    const title = importTitle.trim() || importFile?.name?.replace(/\.pdf$/i, '') || 'Imported book';
    if (!window.confirm(t('admin.import_cover_confirm', 'تصميم غلاف جديد لهذا الكتاب؟ صورة واحدة مدفوعة (~$0.04).'))) return;
    setImportCoverBusy(true);
    const toastId = toast.loading(t('admin.import_cover_designing', 'جاري تصميم الغلاف...'));
    try {
      const res = await adminApi.designImportedCover({
        title,
        author: importAuthor.trim() || undefined,
        subject: importSubject.trim() || undefined,
        widthMm: importResult.widthMm,
        heightMm: importResult.heightMm,
        interiorPages: importResult.interiorPages,
      });
      if (res.success) {
        setImportCover(res);
        toast.success(t('admin.import_cover_done', 'تم تصميم الغلاف ✅ سيُرسل بدل الصفحة الأولى'), { id: toastId });
      } else {
        toast.error(res.message || 'فشل التصميم', { id: toastId });
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err.message || 'فشل التصميم', { id: toastId });
    } finally {
      setImportCoverBusy(false);
    }
  };

  const handleUploadOwnCover = async (file: File | null) => {
    if (!file || !importResult?.interiorPages) return;
    setImportCoverBusy(true);
    const toastId = toast.loading(t('admin.import_cover_uploading', 'جاري رفع الغلاف...'));
    try {
      const res = await adminApi.uploadImportedCover(file, {
        title: importTitle.trim() || importFile?.name?.replace(/\.pdf$/i, '') || 'Imported book',
        widthMm: importResult.widthMm,
        heightMm: importResult.heightMm,
        interiorPages: importResult.interiorPages,
      });
      if (res.success) {
        setImportCover(res);
        if (res.warning) toast(res.warning, { icon: '⚠️', duration: 7000 });
        toast.success(t('admin.import_cover_uploaded', 'تم رفع غلافك ✅ سيُرسل بدل الصفحة الأولى'), { id: toastId });
      } else {
        toast.error(res.message || 'فشل الرفع', { id: toastId });
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err.message || 'فشل الرفع', { id: toastId });
    } finally {
      setImportCoverBusy(false);
    }
  };

  /**
   * Download the EXACT pair that would go to BookPod, so it can be opened and
   * checked first — the same habit the order cards support with "حفظ الملفات".
   * It deliberately reads the same values the send does, including a designed
   * or uploaded cover, so what is reviewed is what is printed.
   */
  /**
   * Which interior goes with the cover that is currently chosen.
   *
   * The importer splits page 1 off as the cover, so the default interior is
   * pages 2..N — right when the file really opens with a cover. The moment the
   * owner supplies or designs one, page 1 is a page of their BOOK, and sending
   * the split interior would drop it. So a custom cover ships the WHOLE file.
   */
  const importInterior = (): { path?: string; pages?: number; full: boolean } =>
    importCover && !importDropFirst
      ? { path: importResult?.objectPath, pages: importResult?.pageCount, full: true }
      : { path: importResult?.interiorPath, pages: importResult?.interiorPages, full: false };

  const handleSaveImportedFiles = () => {
    const coverPath = importCover?.coverPath || importResult?.coverPath;
    const interiorPath = importInterior().path;
    const base = (importFile?.name?.replace(/\.pdf$/i, '') || 'imported-book').slice(0, 40);
    const files = [
      { path: coverPath, name: `${base}-cover.pdf` },
      { path: interiorPath, name: `${base}-interior.pdf` },
    ].filter((f): f is { path: string; name: string } => !!f.path);
    if (!files.length) {
      toast.error(t('admin.no_files_yet', 'لا توجد ملفات بعد — أرسل الطلب للطباعة أولاً'));
      return;
    }
    files.forEach((f) => {
      const a = document.createElement('a');
      a.href = objectPathToUrl(f.path);
      a.download = f.name;
      a.target = '_blank';
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
    });
    toast.success(t('admin.import_files_saved', 'تم تنزيل الغلاف والداخل — راجعهما قبل الإرسال'));
  };

  const handleSendImported = async () => {
    if (!importResult?.coverPath || !importResult?.interiorPath) return;
    if (!importSend.name.trim() || !importSend.phone.trim()) {
      toast.error(t('admin.import_need_contact', 'أدخل اسم المستلم ورقم الهاتف.'));
      return;
    }
    const interiorPath = importInterior().path;
    if (!interiorPath) { toast.error(t('admin.import_no_interior', 'لا يوجد ملف داخلي — استورد الكتاب أولاً.')); return; }
    if (!window.confirm(t('admin.import_confirm_send', 'إرسال {{n}} نسخة إلى BookPod للطباعة؟ هذه طباعة حقيقية ومدفوعة.', { n: importSend.qty }))) return;
    setImportSending(true);
    const toastId = toast.loading(t('admin.import_sending', 'جاري الإرسال إلى BookPod...'));
    try {
      const res = await adminApi.submitImportedBook({
        // A designed cover replaces page 1 — that is the whole point of it.
        coverPath: importCover?.coverPath || importResult.coverPath,
        // ...and then page 1 is a page of the book, not a cover, so the whole
        // file is the interior. Sending the split interior would drop it.
        interiorPath: interiorPath,
        title: importFile?.name?.replace(/\.pdf$/i, '') || 'Imported book',
        quantity: importSend.qty,
        widthMm: importResult.widthMm,
        heightMm: importResult.heightMm,
        name: importSend.name.trim(),
        phone: importSend.phone.trim(),
        ...(importSend.printColor ? { printColor: importSend.printColor } : {}),
        ...(importSend.sheetType ? { sheetType: importSend.sheetType } : {}),
        ...(importSend.lamination ? { lamination: importSend.lamination } : {}),
      });
      if (res.success) {
        setImportJob(res);
        toast.success(t('admin.import_sent', 'تم الإرسال — رقم الطلب لدى BookPod: {{id}}', { id: res.jobId }), { id: toastId });
      } else {
        toast.error(res.message || 'فشل الإرسال', { id: toastId });
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err.message || 'فشل الإرسال', { id: toastId });
    } finally {
      setImportSending(false);
    }
  };

  const handleImportBook = async () => {
    if (!importFile) { toast.error(t('admin.import_pick_file', 'اختر ملف PDF أولاً.')); return; }
    setImportBusy(true);
    setImportResult(null);
    setImportJob(null);
    // A cover belongs to the book it was chosen for. Without this the next
    // import silently inherited the previous book's cover — both the review
    // download and the send would have used it.
    setImportCover(null);
    setImportSubject('');
    const toastId = toast.loading(t('admin.import_working', 'جاري تجهيز الملف للطباعة...'));
    try {
      const res = await adminApi.importBook(importFile, {
        widthMm: importTrim.w, heightMm: importTrim.h, bleedMm: 3,
        title: importFile.name.replace(/\.pdf$/i, ''),
      });
      if (res.success) {
        setImportResult(res);
        toast.success(t('admin.import_done', 'جاهز — {{n}} صفحة بمقاس {{w}}×{{h}} مم.', {
          n: res.pageCount, w: res.widthMm, h: res.heightMm,
        }), { id: toastId });
      } else {
        toast.error(res.message || 'فشل التجهيز', { id: toastId });
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err.message || 'فشل التجهيز', { id: toastId });
    } finally {
      setImportBusy(false);
    }
  };

  // How many interior pages a coloring book has.

  // Coloring-book generation: per-theme reference photo + the typed scenes.



  

  // Helper to load default pages from the static story registry
  const loadDefaultPages = (themeId: string) => {
    const registryStory = findStory(themeId);
    if (registryStory) {
      const textPages = registryStory.pages.filter((p) => p.type === 'text');
      const imagePages = registryStory.pages.filter((p) => p.type === 'image');
      const len = Math.max(textPages.length, imagePages.length);
      const pages = [];
      for (let i = 0; i < len; i++) {
        pages.push({
          text: (textPages[i]?.text ?? '').replace(/\[NAME\]/g, '{{name}}'),
          imageSrc: imagePages[i]?.imageSrc ?? '',
        });
      }
      return pages;
    }
    return [];
  };

  // Open the editor: load pages from the DB. If DB is empty, pre-populate with default static pages!
  const openEditor = (index: number) => {
    const theme = settings.themes[index];
    let pages = [];
    if (theme.pages && theme.pages.length > 0) {
      pages = theme.pages.map((p: any) => ({ text: p.text || '', imageSrc: p.imageSrc || '' }));
    } else {
      pages = loadDefaultPages(theme.id);
    }
    setDraftPages(pages);
    setEditingStory(index); // open the editor modal (it only renders when this is non-null)
  };

  const deleteTheme = (index: number) => {
    if (window.confirm(t('admin.delete_confirm', 'هل أنت متأكد من رغبتك في حذف هذا الموضوع؟'))) {
      const newThemes = settings.themes.filter((_: any, idx: number) => idx !== index);
      setSettings({ ...settings, themes: newThemes });
      toast.success(t('admin.theme_deleted', 'تم حذف الموضوع بنجاح!'));
    }
  };


  // getLocalizedPkgLabel used to render this row's name in the dashboard's own
  // language. It is gone on purpose: an editable field must show the value it
  // saves, and this one saved to pkg.label (Arabic) whatever language it had
  // displayed. Customers still see translated names — getPackageLabel does that
  // in the wizard, where nothing is being edited.

  const getLocalizedPkgDesc = (pkg: any) => {
    const defaultArabicDescs = [
      'كتاب ملون بالكامل بجودة عالية',
      'رسومات غير ملونة جاهزة للتلوين',
      'تسجيل صوتي احترافي لقصتك',
      'كتاب إلكتروني للقراءة على الأجهزة',
      'جميع النسخ (الملون + التلوين + الصوتي + الرقمي)'
    ];
    const isCustomized = pkg.desc && !defaultArabicDescs.includes(pkg.desc);
    if (isCustomized) return pkg.desc;
    const key = `step3.pkg_${pkg.id}_desc`;
    const translated = t(key);
    return translated !== key ? translated : pkg.desc;
  };


  useEffect(() => {
    if (!isLoading) {
      if (!isAuthenticated || user?.role !== 'admin') {
        navigate('/dashboard');
        toast.error(t('admin.unauthorized'));
      }
    }
  }, [isLoading, isAuthenticated, user, navigate]);

  useEffect(() => {
    if (user?.role === 'admin') {
      fetchTeam();
      fetchSettings();
      fetchOrders();
      fetchMessages();
      fetchAllStories();
    }
  }, [user]);

  const fetchAllStories = async () => {
    setStoriesLoading(true);
    try {
      const res = await adminApi.getAllStories();
      if (res.success) setAllStories(res.stories || []);
    } catch (err) {
      console.error(err);
    } finally {
      setStoriesLoading(false);
    }
  };

  const fetchTeam = async () => {
    try {
      const res = await adminApi.getTeam();
      if (res.success) setTeam(res.admins);
    } catch (err) {
      console.error(err);
    }
  };

  const fetchSettings = async () => {
    try {
      const res = await adminApi.getSettings();
      if (res.success) setSettings(res.settings);
    } catch (err) {
      console.error(err);
    }
  };

  const fetchOrders = async () => {
    try {
      const res = await adminApi.getAllOrders();
      if (res.success) setOrders(res.orders);
    } catch (err) {
      console.error(err);
    }
  };

  const fetchMessages = async () => {
    try {
      const res = await adminApi.getMessages();
      if (res.success) setMessages(res.messages);
    } catch (err) {
      console.error(err);
    }
  };

  /**
   * Mark a contact-form message handled (or put it back).
   *
   * Optimistic: the list is the owner's own working surface and a round-trip
   * of lag on a tick makes it feel broken. On failure it goes back exactly as
   * it was and says so, rather than leaving a tick the server never accepted.
   */
  const toggleMessageRead = async (id: string, next: boolean) => {
    const before = messages;
    setMessages((prev) => prev.map((m: any) => (m._id === id ? { ...m, isRead: next } : m)));
    try {
      const res = await adminApi.setMessageRead(id, next);
      if (!res?.success) throw new Error();
    } catch {
      setMessages(before);
      toast.error(t('admin.msg_mark_fail', 'ما زبطت — جرّب كمان مرة'));
    }
  };

  const handleDeleteMessage = async (id: string) => {
    if (!window.confirm(t('admin.confirm_delete_message', 'حذف هذه الرسالة؟'))) return;
    try {
      const res = await adminApi.deleteMessage(id);
      if (res.success) setMessages((prev) => prev.filter((m) => m._id !== id));
    } catch (err) {
      console.error(err);
      toast.error(t('admin.delete_failed', 'فشل الحذف'));
    }
  };

  // Open the full customer profile for a message sender (account + books + messages).
  const openCustomer = async (email: string) => {
    if (!email) return;
    setCustomerLoading(true);
    setCustomer({ email }); // opens the modal with a loading state
    try {
      const res = await adminApi.getCustomer(email);
      if (res.success) setCustomer(res.customer);
      else { toast.error(t('admin.customer_load_failed', 'تعذّر تحميل بيانات العميل')); setCustomer(null); }
    } catch (err) {
      console.error(err);
      toast.error(t('admin.customer_load_failed', 'تعذّر تحميل بيانات العميل'));
      setCustomer(null);
    } finally {
      setCustomerLoading(false);
    }
  };

  const handleAddAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsAddingAdmin(true);
    try {
      const res = await adminApi.addAdmin({ email: adminForm.email });
      if (res.success) {
        toast.success(t('admin.add_admin_success'));
        setAdminForm({ name: '', email: '', password: '' });
        fetchTeam();
      }
    } catch (err: any) {
      toast.error(err.response?.data?.message || t('admin.add_admin_fail'));
    } finally {
      setIsAddingAdmin(false);
    }
  };

  const handleRemoveAdmin = async (id: string, name: string) => {
    if (!window.confirm(t('admin.confirm_remove_admin', { name, defaultValue: `إزالة ${name} من فريق المشرفين؟` }))) return;
    try {
      const res = await adminApi.removeAdmin(id);
      if (res.success) {
        toast.success(t('admin.remove_admin_success', 'تمت الإزالة'));
        fetchTeam();
      }
    } catch (err: any) {
      toast.error(err.response?.data?.message || t('admin.remove_admin_fail', 'فشل في الإزالة'));
    }
  };

  const saveSettings = async (newSettings: any) => {
    try {
      const res = await adminApi.updateSettings(newSettings);
      if (res.success) {
        toast.success(res.message);
        setSettings(res.settings);
      }
    } catch (err: any) {
      toast.error(t('admin.save_settings_fail'));
    }
  };

  // Publish/unpublish a real book on the public home page. Optimistic, rolled
  // back if the save fails.
  /**
   * Publish/unpublish one book on one public surface. Real books carry the flag
   * on their Story document; demo cards have none, so theirs lives in
   * settings.demoCards keyed by the card key. One handler either way so both
   * kinds of card behave identically in the UI.
   */
  const toggleVisibility = async (book: any, surface: 'home' | 'stories') => {
    const field = surface === 'home' ? 'showcase' : 'showcaseStories';
    const next = !book[field];
    const busyKey = book.storyId || book.demoKey;
    setVisBusy(`${busyKey}:${surface}`);

    const okMsg = surface === 'home'
      ? (next ? t('admin.showcase_added', 'تمت إضافة الكتاب للصفحة الرئيسية ✅') : t('admin.showcase_removed', 'تمت إزالة الكتاب من الصفحة الرئيسية'))
      : (next ? t('admin.stories_added', 'تمت إضافة الكتاب لصفحة القصص ✅') : t('admin.stories_removed', 'تمت إزالة الكتاب من صفحة القصص'));

    try {
      if (book.isDemo) {
        const merged = { ...(settings.demoCards || {}) };
        merged[book.demoKey] = { ...(merged[book.demoKey] || {}), [surface]: next };
        setSettings({ ...settings, demoCards: merged });
        const res = await adminApi.updateSettings({ demoCards: { [book.demoKey]: merged[book.demoKey] } });
        if (!res.success) throw new Error();
      } else {
        setAllStories((prev) => prev.map((x) => (x._id === book.storyId ? { ...x, [field]: next } : x)));
        const res = await adminApi.updateStory(book.storyId, { [field]: next });
        if (!res.success) throw new Error();
      }
      toast.success(okMsg);
    } catch {
      if (book.isDemo) setSettings((prev: any) => ({ ...prev }));
      else setAllStories((prev) => prev.map((x) => (x._id === book.storyId ? { ...x, [field]: !next } : x)));
      toast.error(t('admin.save_settings_fail'));
    } finally {
      setVisBusy(null);
    }
  };

  // Cash-on-delivery orders are confirmed orders, not unpaid ones. Showing
  // "بانتظار الدفع" for them was wrong — that wording belongs to card checkouts
  // that genuinely haven't completed.
  const isSettled = (o: any) => o?.paymentStatus === 'paid' || o?.paymentMethod === 'cash';
  const payLabel = (o: any) =>
    o?.paymentStatus === 'paid' ? t('admin.paid')
    : o?.paymentMethod === 'cash' ? t('admin.paid_cash', 'مدفوع نقداً عند الاستلام')
    : t('admin.pending_payment');

  const [printingBookKey, setPrintingBookKey] = useState<string | null>(null);
  // Stories & Themes: preview the book as a boy or a girl. Only affects the
  // ع/EN/עב preview links, never any saved data.
  // Narrows الكتب الجاهزة to one public surface. null = show everything.
  // Series parts are shown to the OWNER only — customers see plain titles.
  const themeSerieses = useMemo(() => seriesCounts(settings?.themes || []), [settings]);
  const [bookFilter, setBookFilter] = useState<'home' | 'stories' | null>(null);
  // Free-text search over الكتب الجاهزة — the list is long enough that
  // scrolling for one book is slower than typing its name.
  const [bookSearch, setBookSearch] = useState('');
  // "Which books can I actually send to the printer?" — answered from storage,
  // because the theme record lists the object paths it EXPECTS and reads as
  // complete before anything is generated. Loaded on demand: it lists every
  // theme's folder, which is slower than a page render should be.
  const [readiness, setReadiness] = useState<any>(null);
  const [readinessBusy, setReadinessBusy] = useState(false);
  // A log of what was actually sent to the printer. Demo books and imported
  // PDFs kept no record at all, so when the boxes arrive there was nothing to
  // match them against — and when a send looked wrong, nothing to audit.
  const [printJobs, setPrintJobs] = useState<any[] | null>(null);
  // The log is mostly cancelled test sends — sixteen of them — which buried the
  // real ones. Hidden by default, one click away, and nothing is deleted:
  // this is the only record of what was ever sent to a printer.
  const [hideCancelledJobs, setHideCancelledJobs] = useState(true);
  const [showAllJobs, setShowAllJobs] = useState(false);
  // The real counts, shown beside each field so an override is always made
  // with the true number in view.
  const [liveStats, setLiveStats] = useState<any | null>(null);
  const [sendingDigitalId, setSendingDigitalId] = useState<string | null>(null);

  /**
   * Tell the customer their book is ready to read in their account. Sends a
   * message and an email; attaches no file.
   */
  const handleSendDigital = async (order: any) => {
    if (order.digitalSentAt
      && !window.confirm(t('admin.send_digital_again', 'سبق وأرسلته لهذا العميل. تريد إرساله مرة ثانية؟'))) return;
    setSendingDigitalId(order._id);
    const toastId = toast.loading(t('admin.sending', 'جارٍ الإرسال...'));
    try {
      const res = await adminApi.sendOrderDigital(order._id);
      if (!res?.success) throw new Error(res?.message);
      // Say which actually happened: "sent" over an email that never left
      // would leave the owner thinking the customer was told.
      toast.success(
        res.emailed
          ? t('admin.send_digital_ok_mail', 'تم الإرسال — بيشوفه بحسابه ووصله إيميل ✅')
          : t('admin.send_digital_ok', 'تم الإرسال — بيشوفه لما يدخل حسابه ✅'),
        { id: toastId, duration: 6000 },
      );
      fetchOrders();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err.message || t('admin.send_failed_generic', 'فشل الإرسال'), { id: toastId });
    } finally {
      setSendingDigitalId(null);
    }
  };



  // Paying a BookPod print run by card. Admin-only by construction: this whole
  // page is behind adminOnly, and the card never leaves this form except in the
  // single request that charges it — nothing is stored, here or on the server.
  const [payJob, setPayJob] = useState<any | null>(null);
  const [payCard, setPayCard] = useState({ cardNumber: '', expiryMonth: '', expiryYear: '', cvv: '', citizenId: '' });
  const [payBusy, setPayBusy] = useState(false);
  const [payStuck, setPayStuck] = useState<string | null>(null);

  const submitPayment = async () => {
    if (!payJob || payBusy) return;
    setPayBusy(true);
    setPayStuck(null);
    const toastId = toast.loading(t('admin.pay_working', 'جاري الدفع…'));
    try {
      const res = await adminApi.payPrintJob(String(payJob.bookpodJobId), {
        cardNumber: payCard.cardNumber,
        expiryMonth: Number(payCard.expiryMonth),
        expiryYear: Number(payCard.expiryYear),
        cvv: payCard.cvv,
        citizenId: payCard.citizenId || undefined,
      });
      if (res?.success) {
        toast.success(t('admin.pay_ok', 'تم الدفع ✅ رقم الفاتورة: {{ref}}', { ref: res.paymentReference || '—' }), { id: toastId, duration: 9000 });
        setPayJob(null);
        setPayCard({ cardNumber: '', expiryMonth: '', expiryYear: '', cvv: '', citizenId: '' });
        loadPrintJobs();
      } else {
        toast.error(res?.message || t('admin.pay_failed', 'فشل الدفع'), { id: toastId, duration: 9000 });
      }
    } catch (err: any) {
      const d = err?.response?.data || {};
      // The one thing that must never be lost in a toast: when the money may
      // already have moved, trying another card can charge the first twice.
      if (d.reconcile) {
        setPayStuck(d.message || t('admin.pay_unknown', 'نتيجة الدفع غير مؤكدة.'));
        toast.error(t('admin.pay_reconcile_short', 'وقف — راجع BookPod قبل أي محاولة ثانية'), { id: toastId, duration: 12000 });
      } else {
        toast.error(d.message || err.message || t('admin.pay_failed', 'فشل الدفع'), { id: toastId, duration: 9000 });
      }
    } finally {
      setPayBusy(false);
    }
  };
  // Who signed up and who came back — the dash could show orders but never people.
  const [customers, setCustomers] = useState<any | null>(null);
  // Who actually came to the site today — named where they signed in.
  const [visits, setVisits] = useState<any[] | null>(null);
  const [visitWeek, setVisitWeek] = useState<any[] | null>(null);
  /** What visitors looked at and where they stopped, not just how many came. */
  const [behaviour, setBehaviour] = useState<any | null>(null);
  /** Visits from the owner's own browsers, left out of every number in the tab. */
  const [ownerExcluded, setOwnerExcluded] = useState(0);
  // Sending a demo book is a real, paid print run, so it is deliberate: pick a
  // book, fill in who it ships to, confirm.
  const [sendBook, setSendBook] = useState<{ id: string; label?: string } | null>(null);
  const [sendForm, setSendForm] = useState({
    childName: '', fullName: '', phone: '',
    // Print choices. Empty means "whatever this kind of book normally uses",
    // which is what every job before this used.
    printColor: '', sheetType: '', lamination: '',
  });
  const [sendBusy, setSendBusy] = useState(false);
  // Free-text search over the ORDERS list. The card shows a short id like
  // #C496F510, which is the handle used to talk about an order — but there was
  // no way to look one up by it, so finding a specific order meant scrolling
  // the whole list. Matches the id, the customer and the child too, since the
  // question is usually "where is so-and-so's order".
  const [orderSearch, setOrderSearch] = useState('');
  // `${storyId|demoKey}:${surface}` while one publish toggle is in flight.
  const [visBusy, setVisBusy] = useState<string | null>(null);

  // A thread with one customer, opened from their row in the customers list.
  const [threadFor, setThreadFor] = useState<any | null>(null);
  const [thread, setThread] = useState<any[] | null>(null);
  const [threadBody, setThreadBody] = useState('');
  const [threadBusy, setThreadBusy] = useState(false);
  /** Unread counts per account, so a row can show that someone is waiting. */
  const [msgCounts, setMsgCounts] = useState<Record<string, any>>({});

  // The messenger: every conversation on the left, the open one on the right.
  const [convos, setConvos] = useState<any[] | null>(null);
  const [openConvo, setOpenConvo] = useState<any | null>(null);

  // Starting a conversation with someone who has never written to us. The
  // inbox only knows people with a thread, so the picker comes from the
  // customer list instead.
  const [newChatOpen, setNewChatOpen] = useState(false);

  const startChatWith = (userId: string) => {
    const c = (customers?.customers || []).find((x: any) => String(x._id || x.id) === String(userId));
    if (!c) return;
    setNewChatOpen(false);
    openConversation({ userId: String(c._id || c.id), name: c.name, email: c.email, waitingOnUs: 0 });
  };

  const loadConversations = async () => {
    try {
      const res = await adminApi.getConversations();
      if (res?.success) setConvos(res.conversations);
    } catch { setConvos([]); }
  };

  /** Open one conversation, and mark what they sent us as read. */
  const openConversation = async (c: any) => {
    setOpenConvo(c);
    setThread(null);
    setThreadFor({ _id: c.userId, id: c.userId, name: c.name });
    setThreadBody('');
    try {
      const res = await adminApi.getCustomerThread(c.userId);
      if (res?.success) setThread(res.messages);
      if (c.waitingOnUs > 0) {
        await adminApi.markThreadRead(c.userId);
        setConvos((prev) => (prev || []).map((x) => (x.userId === c.userId ? { ...x, waitingOnUs: 0 } : x)));
      }
    } catch { setThread([]); }
  };

  const openThread = async (c: any) => {
    const id = c._id || c.id;
    setThreadFor(threadFor && (threadFor._id || threadFor.id) === id ? null : c);
    setThread(null);
    setThreadBody('');
    if (threadFor && (threadFor._id || threadFor.id) === id) return;
    try {
      const res = await adminApi.getCustomerThread(id);
      if (res?.success) setThread(res.messages);
    } catch { setThread([]); }
  };

  const sendThreadMessage = async () => {
    if (!threadFor || !threadBody.trim() || threadBusy) return;
    setThreadBusy(true);
    const toastId = toast.loading(t('admin.msg_sending', 'جاري الإرسال...'));
    try {
      const id = threadFor._id || threadFor.id;
      const res = await adminApi.messageCustomer(id, threadBody.trim());
      if (!res?.success) throw new Error(res?.message);
      setThread((prev) => [...(prev || []), { id: res.message.id, body: threadBody.trim(), fromAdmin: true, readAt: null, createdAt: res.message.createdAt }]);
      setThreadBody('');
      // Keep the inbox in step: the row's preview and its ordering both just
      // changed, and re-reading is cheaper than trying to patch them by hand.
      if (tab === 'messages') loadConversations();
      // Say which actually happened. "Sent" over an email Resend refused would
      // leave the owner thinking the customer was told when they were not.
      toast.success(
        res.emailed
          ? t('admin.msg_sent_mail', 'تم الإرسال — وصلته إيميل كمان ✅')
          : res.emailReason === 'shared-sender'
            ? t('admin.msg_sent_no_mail', 'تم الإرسال — بيشوفها بحسابه. الإيميل ما انبعت (لازم توثيق النطاق بـ Resend).')
            : t('admin.msg_sent', 'تم الإرسال — بيشوفها لما يدخل حسابه ✅'),
        { id: toastId, duration: res.emailed ? 4000 : 7000 },
      );
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err.message || t('admin.msg_failed', 'فشل الإرسال'), { id: toastId });
    } finally {
      setThreadBusy(false);
    }
  };

  // Sending a book into a customer's account: which book, and to whom.
  const [giftBook, setGiftBook] = useState<any | null>(null);
  const [giftUserId, setGiftUserId] = useState('');
  const [giftNote, setGiftNote] = useState('');
  const [giftBusy, setGiftBusy] = useState(false);

  /** The customer list is loaded by its own tab, so fetch it if it is missing. */
  const openGift = (b: any) => {
    setGiftBook(b);
    setGiftUserId('');
    setGiftNote('');
    if (!customers) loadCustomers();
  };

  const sendGift = async () => {
    if (!giftBook || !giftUserId || giftBusy) return;
    setGiftBusy(true);
    const toastId = toast.loading(t('admin.gift_sending', 'جاري الإرسال...'));
    try {
      const res = await adminApi.sendBookToCustomer({
        userId: giftUserId,
        childName: giftBook.childName,
        childGender: giftBook.childGender,
        theme: giftBook.theme,
        language: i18n.language,
        // A colouring book's artwork lives in its own fields, and the customer's
        // reader looks for it there — sending it as `cover`/`images` would show
        // the line art as if it were a story.
        ...(giftBook.isColoring
          ? { coloringCover: giftBook.cover, coloringImages: giftBook.images, coloringBackCover: giftBook.back }
          : { cover: giftBook.cover, images: giftBook.images, back: giftBook.back }),
        note: giftNote,
      });
      if (!res?.success) throw new Error(res?.message);
      toast.success(
        res.emailed
          ? t('admin.gift_sent_mail', 'تم إرسال الكتاب لحساب {{name}} — ووصلته رسالة وإيميل ✅', { name: res.customer?.name || '' })
          : t('admin.gift_sent', 'تم إرسال الكتاب لحساب {{name}} — والرسالة بتظهرله بحسابه ✅', { name: res.customer?.name || '' }),
        { id: toastId },
      );
      setGiftBook(null);
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err.message || t('admin.gift_failed', 'فشل الإرسال'), { id: toastId });
    } finally {
      setGiftBusy(false);
    }
  };

  /**
   * Every book in one list: the real stories customers/we generated, plus the
   * curated theme demos. They used to be two separate sections with different
   * shapes, so nothing could act on "all books" uniformly.
   */
  // A book is "mine" when its story belongs to the owner or anyone on the team;
  // everything else came from a real customer's order. Compared by user id, not
  // by name — the owner has more than one account (a personal and a business
  // one), and both must count as mine.
  const staffIds = useMemo(() => {
    const ids = new Set<string>();
    if (user?.id) ids.add(String(user.id));
    for (const m of team) if (m?._id) ids.add(String(m._id));
    return ids;
  }, [user, team]);

  const allBooks = useMemo(() => {
    const themeById: Record<string, any> = {};
    for (const th of (settings?.themes || [])) themeById[th.id] = th;
    const label = (id: string) => t(`step2.theme_${id}`, { defaultValue: themeById[id]?.label || id }) as string;
    const dateOf = (d?: string) => d ? new Date(d).toLocaleDateString(
      i18n.language === 'ar' ? 'ar-EG' : i18n.language === 'he' ? 'he-IL' : 'en-US') : '';

    // Real generated stories (a customer order, or one we built).
    const real = allStories
      .filter((s: any) => (s?.generatedImages?.length ?? 0) > 0 || s?.generatedCover)
      .map((s: any) => ({
        key: `story-${s._id}`,
        storyId: s._id,
        printKey: String(s._id),
        // Demos have no owner and always count as the owner's own.
        isMine: staffIds.has(String(s.userId?._id || s.userId || '')),
        showcase: !!s.showcase,
        showcaseStories: !!s.showcaseStories,
        homeTag: s.homeTag || '',
        childName: s.childName,
        childGender: s.childGender,
        theme: s.theme,
        themeLabel: String(s.bookPackage || '').includes('coloring') || String(s.theme || '').includes('coloring')
          ? t('admin.coloring_book', 'كتاب تلوين') : label(s.theme),
        cover: s.generatedCover || s.generatedImages?.[0],
        back: s.generatedPortrait,
        images: s.generatedImages || [],
        childPhoto: s.childPhotoUrl,
        mode: s.mode,
        date: dateOf(s.createdAt),
        isDemo: false,
        // A copy the owner placed in a customer's account by hand. It is the
        // same book as the original, so it must not look like a second one to
        // print — and it must never be deleted as a duplicate: it is what that
        // customer opens in «قصصي».
        grantedCopy: !!s.sentByAdmin,
        isColoring: String(s.bookPackage || '').includes('coloring'),
        viewHref: String(s.bookPackage || '').includes('coloring') ? `/book/${s._id}?view=coloring` : `/book/${s._id}`,
      }));

    const vis: DemoVisibility = settings?.demoCards || {};

    // Curated theme demos — their artwork lives on the theme, not a Story doc.
    const demos = SHOWCASE_CARDS.map((c) => {
      const th = themeById[c.themeId] || {};
      const isColoring = c.themeId.includes('coloring');
      const base = c.storyId && c.storyId.startsWith('theme_') ? null : c.storyId;
      const folder = base ? `magic-fanoose/generated/${base}` : null;
      return {
        key: `demo-${c.key}`,
        isMine: true,
        childName: c.name,
        theme: c.themeId,
        themeLabel: isColoring ? t('admin.coloring_book', 'كتاب تلوين') : label(c.themeId),
        cover: folder ? `${folder}/page-00.png` : th.generatedCover,
        back: folder ? `${folder}/page-99.png` : th.generatedPortrait,
        images: folder
          ? Array.from({ length: 13 }, (_, i) => `${folder}/page-${String(i + 1).padStart(2, '0')}.png`)
          : (th.generatedImages || []),
        emoji: c.emoji,
        date: '',
        isDemo: true,
        demoKey: c.key,
        // Showcase books have no Story document, so their print PDFs are keyed
        // by the card instead — same bucket path, different name.
        printKey: `demo-${c.key}`,
        // Demo cards have no Story doc, so their visibility lives in settings.
        // These are the EFFECTIVE states — an unticked demo is still live on the
        // Stories page by default, so the button must reflect that, not the raw
        // flag. Books made from a real child's photo stay hidden until ticked.
        showcase: demoOnHomePage(c, vis),
        showcaseStories: demoOnStoriesPage(c, vis),
        // Drawn from a real child whose family has not agreed yet. Without this
        // on the row, a book waiting on permission looks exactly like one the
        // owner simply chose not to feature — so the reason it is off the site
        // is invisible, and the obvious fix is to tick it.
        needsPermission: isPrivateCard(c),
        homeTag: vis[c.key]?.tag || '',
        isColoring,
        viewHref: isColoring
          ? `/coloring/${c.themeId}?name=${encodeURIComponent(c.name)}`
          : `/book/${c.themeId}?name=${encodeURIComponent(c.name)}&lng=ar${c.storyId ? `&pin=${c.storyId}` : ''}`,
      };
    });

    // The colouring books we have actually drawn. Their artwork lives on the
    // STORY theme — coloringCover / coloringImages / coloringBackCover — which
    // is neither a Story doc nor a showcase card, so neither list above could
    // see them and twenty sets sat in storage with nothing in الكتب الجاهزة
    // pointing at them. Cover-only sets are listed too: the cover is what the
    // shop card shows, and canPrint already separates a cover from a book.
    // Only the colouring THEMES already have a card of their own (زوو تلوين and
    // friends). Every story theme has a card too, but that card is its story —
    // excluding those would exclude every colouring book there is.
    const cardedColoringThemes = new Set(
      SHOWCASE_CARDS.filter((c) => c.themeId.includes('coloring')).map((c) => c.themeId),
    );
    const coloring = (settings?.themes || [])
      .filter((th: any) => (th.coloringCover || th.coloringImages?.length) && !cardedColoringThemes.has(th.id))
      .map((th: any) => ({
        key: `coloring-${th.id}`,
        printKey: `demo-coloring-${th.id}`,
        isMine: true,
        childName: t('admin.coloring_book', 'كتاب تلوين'),
        theme: th.id,
        themeLabel: label(th.id),
        cover: th.coloringCover,
        back: th.coloringBackCover,
        images: th.coloringImages || [],
        // Show a PAGE, not the cover. A colouring book's cover is full colour
        // by design — it is the only coloured page in the book — so a row of
        // colour covers is indistinguishable from a row of stories, which is
        // the opposite of what this tab is being asked. The first line-art page
        // says what the book is at a glance. Printing still uses `cover`.
        thumb: th.coloringImages?.[0] || th.coloringCover,
        // No pages behind the cover: this is artwork for a shop card, not a
        // book anyone can print or colour, and it should not pretend otherwise.
        coverOnly: !th.coloringImages?.length,
        emoji: '🖍️',
        date: '',
        isDemo: true,
        isColoring: true,
        showcase: false,
        showcaseStories: false,
        homeTag: '',
        // No showcase card and no Story doc means no key to store a publish
        // flag against, and a toggle that saves nowhere is worse than no
        // toggle. These are viewable and printable from here; publishing one
        // means giving it a card first.
        noPublish: true,
        viewHref: `/coloring/${th.id}?name=${encodeURIComponent('باها')}`,
      }));

    return [...real, ...demos, ...coloring].map((b) => ({
      ...b,
      // The print build needs a cover, a back and at least one page.
      canPrint: !!b.cover && !!b.back && (b.images?.length ?? 0) > 0,
    }));
  }, [allStories, settings, t, i18n.language, staffIds]);

  /** Build this book's print-ready PDFs and open them. Never submits to BookPod. */
  const handlePrintBook = async (b: any) => {
    if (printingBookKey) return;
    setPrintingBookKey(b.key);
    const toastId = toast.loading(t('admin.book_printing_toast', '📄 جاري تجهيز ملف الطباعة... (قد يستغرق دقيقة)'));
    try {
      const res = await adminApi.buildPreviewPrint({
        theme: b.theme,
        childName: b.childName || 'الطفل',
        childGender: b.childGender,
        language: i18n.language,
        coverPath: b.cover,
        backPath: b.back,
        imagePaths: b.images,
        childPhotoPath: b.childPhoto,
        isColoring: b.isColoring,
      });
      if (res?.success && res.interiorPath) {
        toast.success(t('admin.book_print_ok', 'تم تجهيز ملف الطباعة ✅'), { id: toastId });
        for (const p of [res.interiorPath, res.coverPath].filter(Boolean)) {
          window.open(objectPathToUrl(p), '_blank');
        }
      } else {
        toast.error(res?.message || t('admin.book_print_fail', 'فشل تجهيز ملف الطباعة'), { id: toastId });
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err.message || t('admin.book_print_fail', 'فشل تجهيز ملف الطباعة'), { id: toastId });
    } finally {
      setPrintingBookKey(null);
    }
  };

  // Wizard feature switch: flip it locally, persist just that one flag, and
  // roll back if the save fails.
  /** Set (or clear, by re-picking the same one) the book's home-page badge. */
  const setHomeTag = async (book: any, tag: HomeTag) => {
    const next: HomeTag | '' = book.homeTag === tag ? '' : tag;
    setVisBusy(`${book.storyId || book.demoKey}:tag`);
    try {
      if (book.isDemo) {
        const merged = { ...(settings.demoCards || {}) };
        merged[book.demoKey] = { ...(merged[book.demoKey] || {}), tag: next || undefined };
        setSettings({ ...settings, demoCards: merged });
        const res = await adminApi.updateSettings({ demoCards: { [book.demoKey]: merged[book.demoKey] } });
        if (!res.success) throw new Error();
      } else {
        setAllStories((prev) => prev.map((x) => (x._id === book.storyId ? { ...x, homeTag: next } : x)));
        const res = await adminApi.updateStory(book.storyId, { homeTag: next || null });
        if (!res.success) throw new Error();
      }
      toast.success(t('admin.save_settings_ok', 'تم الحفظ'));
    } catch {
      toast.error(t('admin.save_settings_fail'));
      fetchAllStories();
    } finally {
      setVisBusy(null);
    }
  };


  useEffect(() => {
    if (tab !== 'showcase') return;
    loadPrintJobs();
    // Which library books already have print PDFs in the bucket. Every book can
    // be ticked; this decides which ones can actually be SENT, since the batch
    // sends files and never builds them.
    // Whether this server can build a print file at all — reported rather than
    // discovered by clicking a button that then fails.
    fetch(`${import.meta.env.VITE_API_URL || 'https://magicfanoos-api-us.onrender.com/api'}/health`)
      .then((r) => r.json())
      .then((h) => setCanBuildPrint({ ok: !!h?.print?.canBuildStory, limitMb: h?.print?.memoryLimitMb, needMb: h?.print?.minMemoryMb }))
      .catch(() => setCanBuildPrint(null));
    const keys = allBooks.map((b: any) => b.printKey).filter(Boolean);
    if (keys.length) {
      adminApi.booksPrintReadiness(keys)
        .then((r) => { if (r?.success) setPrintReady(r.ready || {}); })
        .catch(() => { /* rows just show as needing preparation */ });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, allBooks.length]);
  const shownBooks = useMemo(() => {
    const q = bookSearch.trim().toLowerCase();
    return allBooks.filter((b: any) => {
      const onSurface = bookFilter === 'home' ? b.showcase : bookFilter === 'stories' ? b.showcaseStories : true;
      if (!onSurface) return false;
      if (!q) return true;
      // Match the child's name or the theme, in whatever script either is
      // written in — the owner may search "Baha" or "بهاء" for the same book.
      // Match what the owner can SEE. The card renders the name through
      // localizeName, so a book stored as "Baha" shows as بهاء on an Arabic
      // dashboard — searching بهاء found nothing, which looks broken.
      const shown = localizeName(b.childName || '', i18n.language);
      const hay = `${b.name || ''} ${b.childName || ''} ${shown} ${b.themeLabel || ''} ${b.theme || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [allBooks, bookFilter, bookSearch, i18n.language]);

  /**
   * Orders matching the search box. Searching the SHORT id is the main case —
   * "#C496F510" is how an order gets referred to — so the id is matched with or
   * without the leading '#', in any case, and the full id works too.
   */
  const shownOrders = useMemo(() => {
    // Several orders get discussed together — "C496F510, 212CEB16, 2EE0257D" —
    // so pasting that whole list shows those three rather than nothing. Split on
    // commas and spaces, drop the '#', and match an order if it hits ANY term.
    const terms = orderSearch
      .toLowerCase()
      .split(/[\s,،]+/)
      .map((t) => t.trim().replace(/^#/, ''))
      .filter(Boolean);
    if (!terms.length) return orders;
    return orders.filter((o: any) => {
      const id = String(o._id || '');
      const child = o.storyId?.childName || '';
      const hay = [
        id,
        id.slice(-8),
        o.userId?.name,
        o.userId?.email,
        o.shippingAddress?.phone,
        o.shippingAddress?.fullName,
        child,
        localizeName(child, i18n.language),
        o.storyId?.theme,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return terms.some((term) => hay.includes(term));
    });
  }, [orders, orderSearch, i18n.language]);

  // Item 1: the owner's own books first, customers' orders in their own section
  // underneath — same cards, same buttons, just kept apart so the owner can tell
  // at a glance which books are real orders.
  const bookGroups = useMemo(() => [
    { id: 'mine', label: t('admin.books_mine', 'كتبي'), books: shownBooks.filter((b: any) => b.isMine) },
    { id: 'customers', label: t('admin.books_customers', 'كتب العملاء'), books: shownBooks.filter((b: any) => !b.isMine) },
  ].filter((g) => g.books.length > 0), [shownBooks, t]);

  /**
   * Save the Bit / bank block on its own.
   *
   * "أظهره للعملاء" reads as a switch and sits next to switches that DO apply
   * on click (saveFlag). It did not: it only set local state, and was committed
   * by a button at the bottom of the page labelled «حفظ أسعار الباقات» — which
   * says nothing about transfers. The details got saved and the switch did not,
   * so the option stayed hidden from customers with no sign anything was wrong.
   *
   * Sends only transferPayment; updateSettings applies just the fields it is
   * given, so nothing else on the page can be clobbered by a stray click.
   */
  const saveTransfer = async (next: any) => {
    const previous = settings.transferPayment;
    setSettings({ ...settings, transferPayment: next });
    try {
      const res = await adminApi.updateSettings({ transferPayment: next });
      if (!res.success) throw new Error();
      toast.success(t('admin.save_settings_ok', 'تم الحفظ'));
    } catch {
      setSettings({ ...settings, transferPayment: previous });
      toast.error(t('admin.save_settings_fail'));
    }
  };

  const saveFlag = async (key: 'allowSkipPhoto' | 'aiModeEnabled', value: boolean) => {
    setSettings({ ...settings, [key]: value });
    try {
      const res = await adminApi.updateSettings({ [key]: value });
      if (!res.success) throw new Error();
      toast.success(t('admin.save_settings_ok', 'تم الحفظ'));
    } catch {
      setSettings({ ...settings, [key]: !value });
      toast.error(t('admin.save_settings_fail'));
    }
  };

  if (isLoading || !settings) return <div className="min-h-screen pt-24 text-center text-white/50">{t('admin.loading')}</div>;

  /**
   * The sidebar as something you can read, instead of nine identical buttons.
   *
   * Every tab looked the same, so the only way to find out whether anything
   * needed doing was to click all nine and look. The counts below all come from
   * data already fetched at mount, so they cost nothing extra — and `attention`
   * is the one number that actually means "go and do something": an order the
   * customer has PAID for that has not been sent to BookPod yet.
   *
   * The message badge was left out of the first version of this sidebar
   * because ContactMessage's isRead flag was written by the model and set by
   * nobody — the count would have shown the total forever and never gone down.
   * The inbox can mark a message handled now, so the number can fall to zero
   * and has earned its place here.
   */
  const awaitingPrint = orders.filter((o: any) => o.paymentStatus === 'paid' && !o.bookpodJobId).length;
  const unhandledMessages = messages.filter((m: any) => !m.isRead).length;

  /**
   * What each package has actually earned.
   *
   * This tab let the owner set four prices and never once said which of them
   * anyone buys. قصة ملونة is 84% of the money; دفتر تلوين has been on sale at
   * 60 ₪, visible to every customer, and has never been bought — and the only
   * way to know that was to read the orders tab and count by hand.
   *
   * Admin accounts are excluded for the same reason as the customers tab: the
   * owner's own test orders are 895 ₪ of the 1,170 ₪ total, and a package that
   * looks like a hit because we bought it ourselves is worse than no number.
   */
  const packageSales = (() => {
    const byPkg: Record<string, { n: number; revenue: number }> = {};
    for (const o of orders) {
      if (o.paymentStatus !== 'paid') continue;
      if ((o.userId as any)?.role === 'admin') continue;
      const id = (o.storyId as any)?.bookPackage;
      if (!id) continue;
      byPkg[id] = byPkg[id] || { n: 0, revenue: 0 };
      byPkg[id].n += 1;
      byPkg[id].revenue += o.totalPrice || 0;
    }
    return byPkg;
  })();
  const packageRevenueTotal = Object.values(packageSales).reduce((a, b) => a + b.revenue, 0);

  /**
   * Customers, and what they are actually worth.
   *
   * This tab counted accounts, visits and page views and never once mentioned
   * money — the number a shop actually runs on was the one thing missing.
   *
   * The admin accounts are excluded on purpose. Summing every row gives 1,170 ₪
   * today, but 895 ₪ of that is the owner's own test orders: a headline that
   * flatters the business by four times is worse than no headline. What is left
   * is what people who are not us have paid.
   */
  const realCustomers = (customers?.customers || []).filter((c: any) => c.role !== 'admin');
  const payingCustomers = realCustomers.filter((c: any) => (c.paidOrders || 0) > 0).length;
  const customerRevenue = realCustomers.reduce((sum: number, c: any) => sum + (c.totalSpent || 0), 0);

  /**
   * Buyers first and biggest first, then everyone else by how recently they
   * joined — and the admin accounts last, whatever they have "spent".
   *
   * Newest-first alone put an account that signed up and never came back above
   * a customer on their third book. But ranking purely by spend was no better:
   * it floated the two admin accounts to the top on the strength of test
   * orders this very screen refuses to count as income. Money that does not
   * count as revenue does not earn a place above real customers either.
   */
  const rankedCustomers = [...(customers?.customers || [])].sort((a: any, b: any) => {
    const adminA = a.role === 'admin';
    const adminB = b.role === 'admin';
    if (adminA !== adminB) return adminA ? 1 : -1;
    const pa = (a.paidOrders || 0) > 0;
    const pb = (b.paidOrders || 0) > 0;
    if (pa !== pb) return pa ? -1 : 1;
    if (pa && pb) return (b.totalSpent || 0) - (a.totalSpent || 0);
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
  });

  const NAV_GROUPS: { title: string; items: { id: string; label: string; icon: any; count?: number; attention?: number }[] }[] = [
    {
      title: t('admin.nav_group_work', 'الشغل اليومي'),
      items: [
        { id: 'orders', label: t('admin.tab_orders'), icon: Package, count: orders.length, attention: awaitingPrint },
        { id: 'messages', label: t('admin.tab_messages', 'الرسائل'), icon: Mail, count: messages.length, attention: unhandledMessages },
        { id: 'customers', label: t('admin.tab_customers', 'العملاء'), icon: Users },
      ],
    },
    {
      title: t('admin.nav_group_content', 'المحتوى'),
      items: [
        { id: 'showcase', label: t('admin.tab_showcase', 'الكتب الجاهزة'), icon: BookOpen, count: SHOWCASE_CARDS.length },
        { id: 'stories', label: t('admin.tab_stories'), icon: BookOpen, count: (settings.themes || []).length },
        { id: 'coupons', label: t('admin.tab_coupons', 'أكواد الخصم'), icon: Ticket, count: (settings.coupons || []).length },
      ],
    },
    {
      title: t('admin.nav_group_admin', 'الأرقام والإعدادات'),
      items: [
        { id: 'visitors', label: t('admin.tab_visitors', 'الزوار'), icon: Eye },
        { id: 'pricing', label: t('admin.tab_pricing'), icon: Settings },
        { id: 'team', label: t('admin.tab_team'), icon: Users, count: team.length },
      ],
    },
  ];


  return (
    <div className="min-h-screen pt-24 pb-16 px-4 sm:px-6 lg:px-8">
      <div className="max-w-6xl mx-auto flex flex-col md:flex-row gap-8">
        
        {/* Sidebar */}
        <div className="w-full md:w-64 flex-shrink-0">
          <div className="glass-card p-3 sm:p-4 md:sticky md:top-24 border-red-500/20">
            <h2 className="font-arabic font-bold text-red-400 mb-4 px-2 flex items-center gap-2">
              <ShieldAlert className="w-5 h-5" /> {t('admin.panel_title')}
              {awaitingPrint > 0 && (
                <span className="mr-auto inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-500/20 border border-amber-500/30">
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
                  <span className="font-arabic font-black text-amber-300 text-[11px]" dir="ltr">{awaitingPrint}</span>
                </span>
              )}
            </h2>

            {/* Nine flat buttons became three named groups. On a phone the
                whole stack used to push the actual content a screen and a half
                down, so there it scrolls sideways instead. */}
            <div className="flex md:block gap-4 overflow-x-auto md:overflow-visible scrollbar-none pb-1 md:pb-0 -mx-1 px-1">
              {NAV_GROUPS.map((group) => (
                <div key={group.title} className="md:mb-4 shrink-0 md:shrink">
                  <p className="hidden md:block font-arabic text-white/30 text-[10px] font-bold tracking-wider px-2 mb-1.5 uppercase">
                    {group.title}
                  </p>
                  <div className="flex md:flex-col gap-1.5">
                    {group.items.map((item) => {
                      const on = tab === item.id;
                      return (
                        <button
                          key={item.id}
                          onClick={() => setTab(item.id as any)}
                          className={`group relative flex items-center gap-2.5 px-3 py-2.5 rounded-xl font-arabic font-medium text-sm whitespace-nowrap transition-all duration-300 ${
                            on
                              ? 'bg-gradient-to-l from-red-500/25 to-red-500/5 text-red-300 border border-red-500/30 shadow-lg shadow-red-500/5'
                              : 'text-white/55 border border-transparent hover:bg-white/5 hover:text-white'
                          }`}
                        >
                          <span
                            className={`shrink-0 w-7 h-7 rounded-lg flex items-center justify-center transition-colors ${
                              on ? 'bg-red-500/25' : 'bg-white/5 group-hover:bg-white/10'
                            }`}
                          >
                            <item.icon className="w-3.5 h-3.5" />
                          </span>
                          {item.label}

                          {/* A paid order that has not gone to print yet is the
                              only thing here worth interrupting the owner for. */}
                          {!!item.attention && (
                            <span className="shrink-0 min-w-[20px] h-5 px-1.5 rounded-full bg-amber-500 text-dark-900 font-black text-[10px] flex items-center justify-center" dir="ltr">
                              {item.attention}
                            </span>
                          )}
                          {item.count !== undefined && !item.attention && (
                            <span className={`hidden md:block mr-auto text-[11px] font-bold ${on ? 'text-red-300/70' : 'text-white/25'}`} dir="ltr">
                              {item.count}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Content */}
        <div className="flex-1">
          <div className="glass-card p-6 min-h-[500px]">
            {tab === 'orders' ? (
              <div>
                <div className="flex items-center justify-between mb-5">
                  <h2 className="font-arabic font-bold text-xl text-white">
                    {t('admin.orders_title')}
                    <span className="text-white/40 text-sm font-normal ms-2">
                      ({orders.length}{orderSearch.trim() ? ` · ${shownOrders.length}` : ''})
                    </span>
                  </h2>
                  <MagicButton onClick={fetchOrders} size="sm" variant="outline">{t('admin.refresh_data')}</MagicButton>
                </div>

                <div className="relative mb-4">
                  <Search className="absolute end-3 top-1/2 -translate-y-1/2 w-4 h-4 text-white/30 pointer-events-none" />
                  <input
                    type="text"
                    className="magic-input pe-10"
                    placeholder={t('admin.order_search_ph', 'ابحث برقم الطلب (#C496F510) أو اسم العميل أو الطفل…')}
                    value={orderSearch}
                    onChange={(e) => setOrderSearch(e.target.value)}
                  />
                </div>

                {/* One print order for everything ticked above. */}
                <BatchPrintPanel
                  t={t}
                  rows={batchIds.map((id) => {
                    const o = orders.find((x: any) => x._id === id);
                    const sa = (o && o.shippingAddress) || {};
                    const addr = sa.deliveryMethod === 'pickup'
                      ? t('admin.batch_row_pickup', 'استلام شخصي')
                      : [sa.city, sa.street, sa.buildingNo].filter(Boolean).join('، ') || '—';
                    return {
                      id,
                      code: id.slice(-8).toUpperCase(),
                      title: o?.storyId?.childName || '—',
                      subtitle: o?.userId?.name || '—',
                      detail: `${addr}${sa.phone ? ` · ${sa.phone}` : ''}`,
                      coverUrl: o?.printCoverUrl || undefined,
                      interiorUrl: o?.printInteriorUrl || undefined,
                      onUseAddress: () => setBatchForm({
                        ...batchForm,
                        method: sa.deliveryMethod === 'pickup' ? 'pickup' : 'delivery',
                        name: sa.fullName || o?.userId?.name || '',
                        phone: sa.phone || '',
                        email: o?.userId?.email || '',
                        city: sa.city || '',
                        street: sa.street || '',
                        house: sa.buildingNo || '',
                      }),
                    };
                  })}
                  open={batchOpen}
                  setOpen={setBatchOpen}
                  form={batchForm}
                  setForm={setBatchForm}
                  busy={batchBusy}
                  onSubmit={submitBatch}
                  onClear={() => setBatchIds([])}
                  onRemove={toggleBatch}
                />

                <div className="space-y-3">
                  {shownOrders.length === 0 && orderSearch.trim() ? (
                    <div className="text-center py-16 bg-white/5 rounded-3xl border border-dashed border-white/10">
                      <Search className="w-10 h-10 text-white/20 mx-auto mb-3" />
                      <p className="font-arabic text-white/40">
                        {t('admin.order_search_none', 'لا يوجد طلب مطابق لـ «{{q}}»', { q: orderSearch.trim() })}
                      </p>
                    </div>
                  ) : orders.length === 0 ? (
                    <div className="text-center py-20 bg-white/5 rounded-3xl border border-dashed border-white/10">
                      <Package className="w-12 h-12 text-white/20 mx-auto mb-4" />
                      <p className="font-arabic text-white/40">{t('admin.no_new_orders')}</p>
                    </div>
                  ) : (
                    shownOrders.map((order) => (
                      <div key={order._id} className="bg-dark-700/50 rounded-2xl border border-white/5 p-3.5 hover:border-gold-500/30 transition-all group">
                        <div className="flex flex-col gap-3">
                          {/* Order Info */}
                          <div className="flex-1">
                            <div className="flex flex-wrap items-center gap-2 mb-2.5">
                              {/* Tick to add this book to one shared print order.
                                  Only shown once its files exist and it has not
                                  already gone to BookPod. */}
                              {canBatch(order) && (
                                <label className="flex items-center gap-1.5 cursor-pointer select-none" title={t('admin.batch_pick', 'أضِف هذا الكتاب إلى طلب طباعة واحد') as string}>
                                  <input
                                    type="checkbox"
                                    checked={batchIds.includes(order._id)}
                                    onChange={() => toggleBatch(order._id)}
                                    className="w-4 h-4 accent-gold-500 cursor-pointer"
                                  />
                                  <span className="font-arabic text-[11px] text-white/45">{t('admin.batch_pick_short', 'للطباعة')}</span>
                                </label>
                              )}
                              <div className="px-2 py-0.5 bg-gold-500/10 text-gold-500 rounded-lg text-xs font-bold font-mono">
                                #{order._id.slice(-8).toUpperCase()}
                              </div>
                              <StatusBadge tone={isSettled(order) ? 'green' : 'gold'} icon={isSettled(order) ? CheckCircle : Clock}>
                                {payLabel(order)}
                              </StatusBadge>
                              {/* BookPod production status: sent (in production) vs not yet sent */}
                              {order.bookpodStatus === 'cancelled' ? (
                                <StatusBadge tone="red" icon={AlertCircle}>{t('admin.bookpod_cancelled', 'أُلغي في المطبعة — يحتاج إرسالاً جديداً')}</StatusBadge>
                              ) : order.bookpodStatus === 'submitted' ? (
                                <StatusBadge tone="magic" icon={Package}>{t('admin.bookpod_in_production', 'قيد الإنتاج')}</StatusBadge>
                              ) : order.storyId?.bookPackage === 'ebook' ? (
                                /* A digital copy never goes to a printer, so the
                                   print status could only ever read "waiting to
                                   send" — leaving a delivered e-book looking
                                   permanently unfulfilled in the owner's own
                                   list. What decides this one is whether the
                                   book is built and sitting in the customer's
                                   account. */
                                order.illustrationsStatus === 'ready' ? (
                                  <StatusBadge tone="green" icon={CheckCircle}>
                                    {t('admin.ebook_ready', 'نسخة رقمية — بحساب العميل')}
                                  </StatusBadge>
                                ) : (
                                  <StatusBadge tone="neutral" icon={Clock}>
                                    {t('admin.ebook_building', 'نسخة رقمية — قيد التجهيز')}
                                  </StatusBadge>
                                )
                              ) : (
                                <StatusBadge tone="neutral" icon={Clock}>{t('admin.bookpod_pending', 'بانتظار الإرسال')}</StatusBadge>
                              )}
                              {/* A failed build looked identical to a healthy one
                                  waiting to be sent — one order sat 19 days that
                                  way. The reason was already on the order; it was
                                  just never shown. */}
                              {order.illustrationsStatus === 'failed' && (
                                <StatusBadge tone="red" icon={AlertCircle}>
                                  {t('admin.build_failed', 'فشل البناء')}
                                </StatusBadge>
                              )}
                              {order.storyId?.bookPackage === 'pro' ? (
                                <div className="flex items-center gap-1 text-xs font-black px-2 py-0.5 rounded-lg bg-gradient-to-l from-gold-400 to-amber-500 text-dark-900 shadow-lg shadow-gold-500/40">
                                  ✨ PRO
                                </div>
                              ) : order.storyId?.bookPackage ? (
                                <div className="text-xs font-bold px-2 py-0.5 rounded-lg bg-white/10 text-white/70 font-arabic">
                                  {t(`step3.pkg_${order.storyId.bookPackage}`, order.storyId.bookPackage) as string}
                                </div>
                              ) : null}
                              <div className="font-arabic text-white/40 text-xs italic">
                                {new Date(order.createdAt).toLocaleString(i18n.language === 'ar' ? 'ar-EG' : i18n.language === 'he' ? 'he-IL' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' })}
                              </div>
                            </div>

                            {/* The backend has always recorded WHY a build died
                                (order.illustrationsError). Showing it turns a
                                silent "failed" into something actionable. */}
                            {order.illustrationsStatus === 'failed' && order.illustrationsError && (
                              <div className="mb-2.5 px-3 py-2 rounded-xl bg-red-500/10 border border-red-500/25 flex items-start gap-2">
                                <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                                <p className="font-arabic text-red-300 text-xs leading-relaxed break-words" dir="auto">
                                  {buildErrorText(order.illustrationsError, t)}
                                </p>
                              </div>
                            )}

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                              {/* Customer */}
                              <div className="rounded-xl bg-white/5 border border-white/10 p-2.5 space-y-1.5">
                                <h4 className="font-arabic text-white/40 text-[11px] font-bold uppercase tracking-wide flex items-center gap-1.5">
                                  <Users className="w-3.5 h-3.5 text-gold-500/80" /> {t('admin.customer_info')}
                                </h4>
                                <div className="flex items-center gap-2 font-arabic text-white font-bold text-sm">
                                  <User className="w-4 h-4 text-white/30 shrink-0" /> {order.userId?.name || '—'}
                                </div>
                                {order.userId?.email && (
                                  <a href={`mailto:${order.userId.email}`} dir="ltr" className="flex items-center gap-2 text-white/50 text-sm font-sans hover:text-gold-400 transition-colors truncate">
                                    <Mail className="w-4 h-4 text-white/30 shrink-0" /> <span className="truncate">{order.userId.email}</span>
                                  </a>
                                )}
                                {order.shippingAddress?.phone && (
                                  <div className="flex items-center gap-2 text-white/50 text-sm font-sans" dir="ltr">
                                    <Phone className="w-4 h-4 text-white/30 shrink-0" /> {order.shippingAddress.phone}
                                  </div>
                                )}
                              </div>
                              {/* Story */}
                              <div className="rounded-xl bg-white/5 border border-white/10 p-2.5 space-y-1.5">
                                <h4 className="font-arabic text-white/40 text-[11px] font-bold uppercase tracking-wide flex items-center gap-1.5">
                                  <BookOpen className="w-3.5 h-3.5 text-gold-500/80" /> {t('admin.story_details')}
                                </h4>
                                <div className="flex items-center gap-2 flex-wrap">
                                  {/* Who the book is actually for. */}
                                  <ChildAvatar photoUrl={order.storyId?.childPhotoDisplayUrl} name={order.storyId?.childName} />
                                  <span className="font-arabic text-gold-500 font-bold text-sm">{order.storyId?.childName || t('admin.no_name')}</span>
                                  <button
                                    type="button"
                                    onClick={() => handleToggleGender(order)}
                                    disabled={genderUpdatingId === order._id || !order.storyId?._id}
                                    title={t('admin.toggle_gender_hint', 'اضغط لتبديل جنس الطفل (ولد/بنت)، ثم أعِد تجهيز الملفات')}
                                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-arabic border border-white/15 text-white/80 hover:border-gold-500/50 hover:text-gold-400 transition-all disabled:opacity-50 disabled:cursor-wait"
                                  >
                                    {genderUpdatingId === order._id
                                      ? '…'
                                      : order.storyId?.childGender === 'female'
                                      ? t('admin.gender_girl', '👧 بنت')
                                      : t('admin.gender_boy', '👦 ولد')}
                                  </button>
                                </div>
                                <div className="flex items-center gap-2 font-arabic text-white/60 text-sm">
                                  <Sparkles className="w-4 h-4 text-white/30 shrink-0" /> {order.storyId?.theme ? (t(`step2.theme_${order.storyId.theme}`, { defaultValue: order.storyId.theme }) as string) : '...'}
                                </div>
                                <div className="flex items-center gap-2 font-arabic text-white font-bold text-sm">
                                  <span className="w-4 text-center text-white/30 shrink-0">💰</span> {formatMoney(order.totalPrice, order.currency)}
                                </div>
                              </div>
                            </div>
                          </div>

                          {/* Live build progress — real percentage from the
                              background build, not an open-ended spinner. */}
                          {buildProgress[order._id] && (
                            <div className="rounded-xl bg-purple-500/10 border border-purple-500/30 px-3 py-2" role="status" aria-live="polite">
                              <div className="flex items-center justify-between mb-1">
                                <span className="font-arabic text-purple-200 text-xs font-bold">
                                  🎨 {buildProgress[order._id].stage || t('admin.building_book', 'جاري بناء الكتاب…')}
                                </span>
                                <span className="font-mono text-purple-200 text-xs font-bold">
                                  {buildProgress[order._id].pct}%
                                </span>
                              </div>
                              <div className="h-2 w-full rounded-full bg-white/10 overflow-hidden">
                                <div
                                  className="h-full rounded-full bg-gradient-to-l from-purple-400 via-fuchsia-300 to-purple-500 transition-[width] duration-500"
                                  style={{ width: `${buildProgress[order._id].pct}%` }}
                                />
                              </div>
                            </div>
                          )}

                          <OrderStageRail order={order} t={t} />

                          {/* Actions — grouped under a labelled divider (wraps on narrow screens) */}
                          <div className="pt-2.5 border-t border-white/5">
                            <div className="flex flex-wrap items-center gap-1.5">
                            <ActionButton variant="gold" icon={Eye} to={`/book/${order.storyId?._id}`}>
                              {t('admin.view_story_review')}
                            </ActionButton>
                            {/* While ANY of these actions runs for this order, all three lock so
                                you can't press twice or trigger a conflicting action. The active
                                one shows a clear "working" state (ring + brighter), not just dimmed. */}
                            {(() => { const orderBusy = buildOnlyId === order._id || buildingOrderId === order._id || rerenderingOrderId === order._id; const isBuilt = builtOrderIds.has(order._id); return (<>
                            {/* Build the book for review — generate + prepare files, WITHOUT sending to
                                BookPod. Once built this session it locks as "تم البناء ✅". */}
                            <ActionButton
                              variant="emerald"
                              active={buildOnlyId === order._id}
                              spin={buildOnlyId === order._id}
                              icon={buildOnlyId === order._id ? Clock : isBuilt ? CheckCircle : BookOpen}
                              onClick={() => handleBuildOnly(order)}
                              disabled={orderBusy || isBuilt}
                              className={isBuilt && buildOnlyId !== order._id ? '!bg-emerald-500/25 !text-emerald-200 !border-emerald-500/40 !ring-0 cursor-default' : ''}
                            >
                              {buildOnlyId === order._id ? t('admin.building_short', 'جارٍ البناء...') : isBuilt ? t('admin.built_done', 'تم البناء ✅') : t('admin.build_book', 'بناء الكتاب للمراجعة')}
                            </ActionButton>
                            {/* Look at the actual print files before paying to
                                print them. Sits before the send button because
                                that is the order you want to do it in. */}
                            {(() => {
                              // Two separate doors into the same review, because
                              // they answer different questions and become
                              // available at different times: the artwork exists
                              // the moment a book is built, the PDFs only once
                              // the files are prepared.
                              const hasFiles = !!(order.printInteriorUrl || order.printCoverUrl);
                              const hasArt = !!(order.storyId?.generatedImages?.length || order.storyId?.generatedCover);
                              return (<>
                                <ActionButton
                                  variant="ghost"
                                  icon={Images}
                                  onClick={() => setPreviewOrder({ order, tab: 'pages' })}
                                  disabled={!hasArt}
                                  title={hasArt
                                    ? t('admin.preview_title', 'معاينة الكتاب قبل الإرسال')
                                    : t('admin.preview_nothing', 'لا يوجد كتاب بعد — اضغط «بناء الكتاب للمراجعة» أولاً')}
                                >
                                  {t('admin.preview_btn', 'معاينة الكتاب')}
                                </ActionButton>
                                <ActionButton
                                  variant="ghost"
                                  icon={FileText}
                                  onClick={() => setPreviewOrder({ order, tab: 'interior' })}
                                  disabled={!hasFiles}
                                  title={hasFiles
                                    ? t('admin.print_preview_title', 'معاينة ملفات الطباعة')
                                    : t('admin.save_folder_needs_files', 'لا توجد ملفات طباعة بعد — اضغط «إعادة تجهيز الملفات» أولاً (مجاني)')}
                                >
                                  {t('admin.print_preview_btn', 'معاينة الطباعة')}
                                </ActionButton>
                              </>);
                            })()}
                            <ActionButton
                              variant="magic"
                              active={buildingOrderId === order._id}
                              spin={buildingOrderId === order._id}
                              icon={buildingOrderId === order._id ? Clock : Package}
                              onClick={() => handleSendToBookPod(order)}
                              disabled={orderBusy}
                            >
                              {buildingOrderId === order._id ? t('admin.sending', 'جارٍ الإرسال...') : t('admin.send_to_bookpod', 'إرسال إلى BookPod')}
                            </ActionButton>
                            {/* The digital half of "the book is done": hand it
                                to the customer to READ in their account. No
                                file is attached — whether they may also
                                download the PDF is decided by the package they
                                bought, not by this button. */}
                            <ActionButton
                              variant="ghost"
                              active={sendingDigitalId === order._id}
                              spin={sendingDigitalId === order._id}
                              icon={Mail}
                              onClick={() => handleSendDigital(order)}
                              disabled={order.illustrationsStatus !== 'ready' || orderBusy}
                            >
                              {sendingDigitalId === order._id
                                ? t('admin.sending', 'جارٍ الإرسال...')
                                : order.digitalSentAt
                                  ? t('admin.sent_digital_done', 'أُرسل للعميل ✅')
                                  : t('admin.send_digital', 'أرسل للعميل (قراءة)')}
                            </ActionButton>
                            {/* Free re-render of print files from existing images */}
                            <ActionButton
                              variant="ghost"
                              active={rerenderingOrderId === order._id}
                              spin={rerenderingOrderId === order._id}
                              icon={RefreshCw}
                              onClick={() => handleReRenderFiles(order)}
                              disabled={order.illustrationsStatus !== 'ready' || orderBusy}
                            >
                              {rerenderingOrderId === order._id ? t('admin.rerendering_short', 'جارٍ التجهيز...') : t('admin.rerender_files', 'إعادة تجهيز الملفات')}
                            </ActionButton>
                            </>); })()}
                            {/* Card payments land in the BookPod account with no
                                webhook to tell us, so a person confirms them.
                                Shown only while the money is genuinely open —
                                a cash-on-delivery order is settled on delivery,
                                not here. */}
                            {order.paymentStatus === 'pending' && order.paymentMethod !== 'cash' && (
                              <ActionButton
                                variant="gold"
                                icon={CheckCircle}
                                active={confirmingPayId === order._id}
                                spin={confirmingPayId === order._id}
                                onClick={() => handleConfirmPayment(order)}
                                disabled={!!confirmingPayId}
                              >
                                {confirmingPayId === order._id
                                  ? t('admin.confirming_payment_short', 'جارٍ التأكيد...')
                                  : t('admin.confirm_payment', 'تأكيد الدفع')}
                              </ActionButton>
                            )}
                            {/* Admin-only: download the print-ready files.
                                Building a book makes the IMAGES; the print PDFs
                                only exist after "إعادة تجهيز الملفات" or a send
                                to BookPod. A grey button with no reason reads as
                                broken — so when there is nothing to save it says
                                what to do instead. */}
                            {(() => {
                              const hasFiles = !!(order.printInteriorUrl || order.printCoverUrl);
                              return (
                                <ActionButton
                                  variant="ghost"
                                  icon={Download}
                                  onClick={() => handleSaveFolder(order)}
                                  disabled={!hasFiles}
                                  title={hasFiles
                                    ? t('admin.save_folder', 'حفظ الملفات')
                                    : t('admin.save_folder_needs_files', 'لا توجد ملفات طباعة بعد — اضغط «إعادة تجهيز الملفات» أولاً (مجاني)')}
                                >
                                  {hasFiles
                                    ? t('admin.save_folder', 'حفظ الملفات')
                                    : t('admin.save_folder_disabled', 'جهّز الملفات أولاً')}
                                </ActionButton>
                              );
                            })()}

                            {/* PRO bundle: the coloring book — its own view / send / re-render / save */}
                            {order.storyId?.bookPackage === 'pro' && !!(order.storyId?.coloringImages?.length) && (
                              <div className="w-full mt-1 pt-3 border-t border-white/10 flex flex-wrap items-center gap-2">
                                <div className="w-full font-arabic text-white/50 text-xs font-bold text-center lg:text-right">🖍️ {t('admin.coloring_book', 'كتاب التلوين')}</div>
                                <ActionButton variant="gold" icon={Eye} to={`/book/${order.storyId?._id}?view=coloring`}>
                                  {t('admin.view_coloring', 'عرض كتاب التلوين')}
                                </ActionButton>
                                <ActionButton
                                  variant="magic"
                                  active={coloringBusyId === order._id}
                                  spin={coloringBusyId === order._id}
                                  icon={coloringBusyId === order._id ? Clock : Package}
                                  onClick={() => handleSubmitColoring(order)}
                                  disabled={coloringBusyId === order._id}
                                >
                                  {coloringBusyId === order._id ? t('admin.sending', 'جارٍ الإرسال...') : t('admin.send_coloring', 'إرسال التلوين للطباعة')}
                                </ActionButton>
                                <ActionButton
                                  variant="ghost"
                                  active={coloringBusyId === order._id}
                                  spin={coloringBusyId === order._id}
                                  icon={RefreshCw}
                                  onClick={() => handleReRenderColoring(order)}
                                  disabled={coloringBusyId === order._id}
                                >
                                  {coloringBusyId === order._id ? t('admin.rerendering_short', 'جارٍ التجهيز...') : t('admin.rerender_files', 'إعادة تجهيز الملفات')}
                                </ActionButton>
                                <ActionButton variant="ghost" icon={Download} onClick={() => handleSaveFolder(order, 'coloring')} disabled={!order.coloringPrintInteriorUrl && !order.coloringPrintCoverUrl}>
                                  {t('admin.save_folder', 'حفظ الملفات')}
                                </ActionButton>
                              </div>
                            )}
                            </div>
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            ) : tab === 'visitors' ? (
              <div>
                <div className="flex items-center justify-between mb-4">
                  <h3 className="font-arabic font-bold text-white text-lg">
                    👣 {t('admin.tab_visitors', 'الزوار')}
                  </h3>
                  <span className="font-arabic text-white/40 text-xs">
                    {t('admin.visitors_hint', 'مين دخل الموقع وشو تصفّح — بدون أسماء')}
                  </span>
                </div>

                {/* Which window to count. The presets answer the everyday
                    question; the two dates answer "how many came the day I
                    posted", which a rolling window never can. */}
                <div className="flex flex-wrap items-end gap-2 mb-4 p-2.5 rounded-xl bg-white/5 border border-white/10">
                  <div className="flex gap-1">
                    {[
                      { d: 1, l: t('admin.range_today', 'اليوم') },
                      { d: 7, l: t('admin.range_7', '٧ أيام') },
                      { d: 30, l: t('admin.range_30', '٣٠ يوم') },
                    ].map((r) => (
                      <button
                        key={r.d}
                        type="button"
                        onClick={() => { setVisitFrom(''); setVisitTo(''); setVisitDays(r.d); }}
                        className={`px-2.5 py-1.5 rounded-lg font-arabic text-[11px] border transition ${
                          !visitFrom && visitDays === r.d
                            ? 'bg-gold-500/20 border-gold-500/50 text-gold-300'
                            : 'bg-white/5 border-white/10 text-white/55 hover:border-white/25'
                        }`}
                      >
                        {r.l}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-end gap-1.5" dir="ltr">
                    <div>
                      <label className="block font-arabic text-white/40 text-[10px] mb-0.5">{t('admin.range_from', 'من')}</label>
                      <input
                        type="date"
                        value={visitFrom}
                        max={visitTo || undefined}
                        onChange={(e) => setVisitFrom(e.target.value)}
                        className="px-2 py-1 rounded-lg bg-white/10 border border-white/15 text-white text-[11px]"
                      />
                    </div>
                    <div>
                      <label className="block font-arabic text-white/40 text-[10px] mb-0.5">{t('admin.range_to', 'إلى')}</label>
                      <input
                        type="date"
                        value={visitTo}
                        min={visitFrom || undefined}
                        onChange={(e) => setVisitTo(e.target.value)}
                        className="px-2 py-1 rounded-lg bg-white/10 border border-white/15 text-white text-[11px]"
                      />
                    </div>
                    {(visitFrom || visitTo) && (
                      <button
                        type="button"
                        onClick={() => { setVisitFrom(''); setVisitTo(''); }}
                        className="px-2 py-1 rounded-lg bg-white/5 border border-white/10 text-white/50 font-arabic text-[11px] hover:border-white/25"
                      >
                        {t('admin.range_clear', 'مسح')}
                      </button>
                    )}
                  </div>
                  {visitFrom && !visitTo && (
                    <span className="font-arabic text-amber-300/70 text-[10px]">
                      {t('admin.range_need_both', 'اختر التاريخين لعرض الفترة')}
                    </span>
                  )}
                </div>
                {/* Whoever came, whether or not they ever made an account. The
                    customers tab answers "who signed up"; this answers "who
                    walked in", and they are different questions. */}
                {!visits ? (
                  <p className="font-arabic text-white/40 text-sm py-8 text-center">
                    {t('common.loading', 'جاري التحميل…')}
                  </p>
                ) : visits.length === 0 ? (
                  <p className="font-arabic text-white/40 text-sm py-8 text-center">
                    {t('admin.visitors_none', 'ما في زيارات مسجّلة بعد.')}
                  </p>
                ) : (
                  <div>
                      <div className="mt-5 pt-4 border-t border-white/10">
                        <p className="font-arabic text-white/70 text-[11px] font-bold mb-2">
                          👣 {t('admin.visits_week', 'آخر ٧ أيام')}
                          {/* Without this the owner's own browsing — searching
                              for the shop, checking a page — was most of the
                              traffic the tab reported. */}
                          {ownerExcluded > 0 && (
                            <span className="font-normal text-white/45">
                              {' · '}{t('admin.visits_owner_excluded', 'بدون زياراتك أنت ({{n}})', { n: ownerExcluded })}
                            </span>
                          )}
                        </p>

                        {/* Where people stop. Counted once per VISITOR per
                            step, so refreshing the wizard does not read as ten
                            people reaching it. */}
                        {behaviour && (
                          <div className="mb-3 p-2.5 rounded-xl bg-white/5 border border-white/10">
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-2">
                              {[
                                { v: behaviour.visitors, l: t('admin.b_visitors', 'زائر') },
                                { v: behaviour.views, l: t('admin.b_views', 'صفحة') },
                                { v: behaviour.pagesPerVisitor, l: t('admin.b_per', 'صفحة/زائر') },
                                { v: behaviour.multiPage, l: t('admin.b_multi', 'تصفّح أكثر من صفحة') },
                              ].map((x, i) => (
                                <div key={i} className="text-center">
                                  <div className="font-arabic font-black text-white text-sm" dir="ltr">{x.v}</div>
                                  <div className="font-arabic text-white/40 text-[10px]">{x.l}</div>
                                </div>
                              ))}
                            </div>

                            {/* A funnel exists to answer one question: where
                                do people leave? Seven equal tiles showed the
                                counts and hid the answer — 19 → 6 → 3 is three
                                numbers, but "68% left at the stories page" is a
                                decision. Each stage is drawn to scale, and the
                                worst drop is called out by name. */}
                            {(() => {
                              const f = behaviour.funnel || {};
                              const stages = [
                                { n: behaviour.visitors, l: t('admin.f_visit', 'زار') },
                                { n: f.stories ?? 0, l: t('admin.f_stories', 'شاف القصص') },
                                { n: f.create ?? 0, l: t('admin.f_create', 'بلّش قصة') },
                                { n: f.step2 ?? 0, l: t('admin.f_step2', 'اختار القصة') },
                                { n: f.step3 ?? 0, l: t('admin.f_step3', 'كتب عنوانه') },
                                { n: f.checkout ?? 0, l: t('admin.f_checkout', 'وصل الدفع') },
                                { n: f.paid ?? 0, l: t('admin.f_paid', 'دفع') },
                              ];
                              const top = stages[0].n || 0;
                              // Where the most PEOPLE are lost, not the worst
                              // percentage. By share the final step always wins
                              // while nobody pays — 1 of 1 is −100% and tells
                              // you nothing. Losing 13 of 19 at the stories page
                              // is the thing worth fixing.
                              let worst = -1, worstLost = 0;
                              for (let i = 1; i < stages.length; i++) {
                                const lost = stages[i - 1].n - stages[i].n;
                                if (lost > worstLost) { worstLost = lost; worst = i; }
                              }
                              return (
                                <div className="mb-2 space-y-0.5" dir="rtl">
                                  {stages.map((st, i) => {
                                    const share = top > 0 ? (st.n / top) * 100 : 0;
                                    const before = i > 0 ? stages[i - 1].n : 0;
                                    const lost = i > 0 ? before - st.n : 0;
                                    const lostPct = before > 0 ? Math.round((lost / before) * 100) : 0;
                                    return (
                                      <div key={i}>
                                        {i > 0 && lost > 0 && (
                                          <div className={`flex items-center gap-1 pr-[92px] py-0.5 font-arabic text-[10px] ${
                                            i === worst ? 'text-red-300 font-bold' : 'text-white/25'}`}>
                                            <span dir="ltr">↓ −{lostPct}%</span>
                                            {i === worst && (
                                              <span>{t('admin.f_worst', '← أكبر تسرّب')}</span>
                                            )}
                                          </div>
                                        )}
                                        <div className="flex items-center gap-2">
                                          <span className="w-[88px] shrink-0 font-arabic text-white/55 text-[11px] text-left">{st.l}</span>
                                          <div className="flex-1 h-5 rounded-md bg-black/25 overflow-hidden relative">
                                            <div
                                              className={`h-full rounded-md transition-all ${
                                                i === stages.length - 1 && st.n > 0 ? 'bg-emerald-500/70'
                                                : st.n === 0 ? 'bg-white/10' : 'bg-gold-500/60'}`}
                                              style={{ width: `${Math.max(share, st.n > 0 ? 6 : 0)}%` }}
                                            />
                                            <span className="absolute inset-y-0 right-2 flex items-center font-arabic font-black text-white text-[11px]" dir="ltr">
                                              {st.n}
                                            </span>
                                          </div>
                                          <span className="w-9 shrink-0 font-arabic text-white/35 text-[10px] text-right" dir="ltr">
                                            {top > 0 ? Math.round(share) : 0}%
                                          </span>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              );
                            })()}

                            {behaviour.topPages?.length > 0 && (
                              <div className="flex flex-wrap gap-1">
                                {behaviour.topPages.map((p: any) => (
                                  <span key={p.path} className="px-1.5 py-0.5 rounded bg-white/5 border border-white/10 font-arabic text-[10px] text-white/55" dir="ltr">
                                    {p.path} · {p.visitors}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        )}

                        {/* Seven days as bars — a spike or a dead week reads at
                            a glance, which a list of rows never does. */}
                        {visitWeek && visitWeek.length > 0 && (
                          <div className="flex items-end gap-1.5 h-16 mb-3" dir="ltr">
                            {visitWeek.map((d: any) => {
                              const peak = Math.max(...visitWeek.map((x: any) => x.visitors), 1);
                              return (
                                // Clicking a bar asks "who came that day" — the
                                // question the chart provokes and could not answer.
                                <button
                                  type="button"
                                  key={d.day}
                                  onClick={() => { setVisitFrom(d.day); setVisitTo(d.day); }}
                                  className="flex-1 flex flex-col items-center gap-1 cursor-pointer"
                                  title={`${d.day}: ${d.visitors} · ${d.views}`}
                                >
                                  <div
                                    className={`w-full rounded-t transition ${
                                      visitFrom === d.day && visitTo === d.day ? 'bg-gold-400' : 'bg-gold-500/70 hover:bg-gold-500'
                                    }`}
                                    style={{ height: `${Math.max((d.visitors / peak) * 44, 3)}px` }}
                                  />
                                  <span className={`text-[9px] ${visitFrom === d.day && visitTo === d.day ? 'text-gold-400 font-bold' : 'text-white/35'}`}>{d.day.slice(5)}</span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                        {/* Every visit in the window, not the first twelve —
                            with a scroll rather than a page that never ends. */}
                        <p className="font-arabic text-white/45 text-[11px] mb-1.5">
                          {t('admin.visits_count', '{{n}} زيارة', { n: visits.length })}
                          {visits.length >= 200 && ` · ${t('admin.visits_capped', 'أول ٢٠٠')}`}
                        </p>
                        <div className="space-y-1.5 max-h-[30rem] overflow-y-auto pe-1">
                          {visits.map((v: any, i: number) => {
                            // How far this one actually got. The trail was the
                            // most useful thing on the row and was truncated to
                            // three greyed-out entries at the end of a line —
                            // so a visitor who reached the payment step looked
                            // exactly like one who loaded the home page and left.
                            const paths: string[] = v.paths || [];
                            const hit = (re: RegExp) => paths.some((p) => re.test(p));
                            const depth =
                              hit(/\/order\/success/) ? 6
                              : hit(/checkout|step-?4/i) ? 5
                              : hit(/step-?3/i) ? 4
                              : hit(/step-?2/i) ? 3
                              : paths.some((p) => p.startsWith('/create')) ? 2
                              : paths.some((p) => p.startsWith('/stories')) ? 1
                              : 0;
                            const STEP = [
                              { l: t('admin.f_visit', 'زار'), c: 'bg-white/10 text-white/45', rail: 'bg-white/10' },
                              { l: t('admin.f_stories', 'شاف القصص'), c: 'bg-white/10 text-white/55', rail: 'bg-white/20' },
                              { l: t('admin.f_create', 'بلّش قصة'), c: 'bg-gold-500/20 text-gold-300', rail: 'bg-gold-500/60' },
                              { l: t('admin.f_step2', 'اختار القصة'), c: 'bg-gold-500/20 text-gold-300', rail: 'bg-gold-500/70' },
                              { l: t('admin.f_step3', 'كتب عنوانه'), c: 'bg-amber-500/20 text-amber-200', rail: 'bg-amber-400' },
                              { l: t('admin.f_checkout', 'وصل الدفع'), c: 'bg-amber-500/25 text-amber-100', rail: 'bg-amber-300' },
                              { l: t('admin.f_paid', 'دفع'), c: 'bg-emerald-500/25 text-emerald-200', rail: 'bg-emerald-400' },
                            ][depth];
                            const notable = depth >= 2;
                            return (
                              <div
                                key={i}
                                className={`relative overflow-hidden rounded-xl border ps-2.5 pe-2 py-2 ${
                                  notable ? 'bg-white/[0.06] border-white/15' : 'bg-white/[0.02] border-white/8'}`}
                              >
                                {/* the rail says how far they got before any text does */}
                                <span className={`absolute inset-y-0 end-0 w-1 ${STEP.rail}`} />

                                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-arabic">
                                  <span className={`px-1.5 py-0.5 rounded font-bold ${STEP.c}`}>{STEP.l}</span>
                                  {v.who ? (
                                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-200">
                                      {v.who.name || v.who.email}
                                    </span>
                                  ) : (
                                    <span className="px-1.5 py-0.5 rounded bg-white/10 text-white/50">
                                      {t('admin.visits_anon', 'زائر بدون حساب')}
                                    </span>
                                  )}
                                  {v.returning && (
                                    <span className="px-1.5 py-0.5 rounded bg-magic-500/20 text-magic-200">
                                      {t('admin.visits_returning', 'رجع مرة ثانية')}
                                    </span>
                                  )}
                                  <span className="text-white/30 ms-auto" dir="ltr">
                                    {v.day} · {new Date(v.lastSeen).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                  </span>
                                </div>

                                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1 text-[10px] font-arabic text-white/35">
                                  <span>{t('admin.visits_from', 'من')}: {v.source}</span>
                                  {v.device && <span>{v.device === 'mobile' ? '📱' : '💻'}</span>}
                                  {v.lang && <span className="uppercase" dir="ltr">{v.lang}</span>}
                                  <span>{t('admin.visits_pages', '{{n}} صفحة', { n: v.views })}</span>
                                </div>

                                {/* The whole journey, as chips, in the order it
                                    happened — not the last three squeezed into
                                    the end of a sentence. */}
                                {paths.length > 0 && (
                                  <div className="flex flex-wrap items-center gap-1 mt-1.5" dir="ltr">
                                    {paths.map((pth: string, k: number) => (
                                      <span key={k} className="flex items-center gap-1">
                                        {k > 0 && <span className="text-white/20 text-[9px]">›</span>}
                                        <span className={`px-1.5 py-0.5 rounded text-[9px] font-mono ${
                                          /step-?[34]|checkout|order\/success/i.test(pth)
                                            ? 'bg-amber-500/15 text-amber-200/90'
                                            : pth.startsWith('/create')
                                              ? 'bg-gold-500/12 text-gold-300/80'
                                              : 'bg-white/5 text-white/40'}`}>
                                          {pth}
                                        </span>
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                  </div>
                )}
              </div>
            ) : tab === 'customers' ? (
              <div>
                <div className="flex items-center justify-between mb-4">
                  <h3 className="font-arabic font-bold text-white text-lg">
                    👥 {t('admin.tab_customers', 'العملاء')}
                    {customers && <span className="text-white/40 text-sm font-normal"> — {customers.summary.total}</span>}
                  </h3>
                  <button
                    onClick={loadCustomers}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/10 text-white/80 border border-white/15 hover:bg-white/15 font-arabic text-sm font-bold"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    {t('admin.customers_load', 'تحديث')}
                  </button>
                </div>

                <p className="font-arabic text-white/35 text-[11px] mb-3">
                  {t('admin.cust_online_hint', '«متصل الآن» = صاحب حساب فتح الموقع خلال آخر ٥ دقائق. الزائر بدون حساب لا يُحسب هنا. التحديث تلقائي كل ٣٠ ثانية.')}
                </p>

                {!customers ? (
                  <p className="font-arabic text-white/40 text-sm">{t('admin.customers_idle', 'جارٍ التحميل…')}</p>
                ) : (
                  <>
                    {/* The four numbers worth knowing before reading any row. */}
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 mb-4">
                      {[
                        { v: customers.summary.online, l: t('admin.cust_online', 'متصل الآن'), live: true },
                        // Everyone who opened the site, account or not — the
                        // number the other three cannot see.
                        { v: customers.summary.visitorsToday ?? 0, l: t('admin.cust_visitors_today', 'زائر اليوم') },
                        { v: customers.summary.visitorsLast7 ?? 0, l: t('admin.cust_visitors_7', 'زائر هذا الأسبوع') },
                        { v: customers.summary.total, l: t('admin.cust_total', 'حساب') },
                        // The two that were missing: who paid, and how much.
                        { v: payingCustomers, l: t('admin.cust_paying', 'زبون دفع'), money: true },
                        { v: `${customerRevenue}₪`, l: t('admin.cust_revenue', 'دخل من العملاء'), money: true },
                      ].map((k: any) => (
                        <div key={k.l} className={`glass-card p-3 text-center ${k.live && k.v > 0 ? 'border-emerald-400/40' : k.money ? 'border-gold-500/25' : ''}`}>
                          <div className={`font-arabic font-black ${k.money ? 'text-xl' : 'text-2xl'} ${k.live && k.v > 0 ? 'text-emerald-400' : 'text-gold-500'}`} dir="ltr">{k.v}</div>
                          <div className="font-arabic text-white/45 text-[11px] mt-0.5 flex items-center justify-center gap-1">
                            {k.live && k.v > 0 && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />}
                            {k.l}
                          </div>
                        </div>
                      ))}
                    </div>

                    <p className="font-arabic text-white/30 text-[10px] mb-2">
                      {t('admin.cust_revenue_note', 'الدخل لا يحسب حسابات المدراء — طلباتك التجريبية غير محسوبة.')}
                    </p>

                    <p className="font-arabic text-white/45 text-[11px] mb-3">
                      {t('admin.cust_secondline', '{{views}} فتحة صفحة اليوم · {{logins}} دخلوا اليوم · {{buyers}} دفعوا فعلاً', {
                        views: customers.summary.viewsToday ?? 0,
                        logins: customers.summary.loginsToday,
                        buyers: customers.summary.buyers,
                      })}
                    </p>

                    {/* Who came today. A name appears only when that browser
                        is signed in — the rest stay as what they did, not who
                        they are. */}

                    <div className="space-y-2">
                      {rankedCustomers.map((c: any) => (
                        <div
                          key={c._id}
                          className={`glass-card p-3 border-e-2 ${
                            (c.paidOrders || 0) > 0 && c.role !== 'admin' ? 'border-e-gold-500/50' : 'border-e-transparent'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                {c.online && <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" title={t('admin.cust_online', 'متصل الآن')} />}
                                <span className="font-arabic font-bold text-white text-sm truncate">{c.name || '—'}</span>
                                {c.role === 'admin' && (
                                  <span className="px-1.5 py-0.5 rounded bg-red-500/20 text-red-300 text-[10px] font-arabic">{t('admin.cust_admin', 'مدير')}</span>
                                )}
                                {c.paidOrders > 0 && (
                                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px] font-arabic">
                                    {t('admin.cust_paid_badge', 'زبون')}
                                  </span>
                                )}
                              </div>
                              <a href={`mailto:${c.email}`} className="font-arabic text-white/50 text-[11px] hover:text-gold-500" dir="ltr">{c.email}</a>
                              {c.phone && <span className="font-arabic text-white/35 text-[11px] mr-2" dir="ltr">{c.phone}</span>}
                            </div>
                            <div className="text-left shrink-0">
                              {c.totalSpent > 0 && <div className="font-arabic font-black text-gold-500 text-lg" dir="ltr">{c.totalSpent}₪</div>}
                              <div className="font-arabic text-white/35 text-[11px]">
                                {t('admin.cust_orders', '{{n}} طلب', { n: c.orders })}
                              </div>
                            </div>
                          </div>
                          <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 pt-2 border-t border-white/10 font-arabic text-[11px] text-white/40">
                            <span>{t('admin.cust_joined', 'انضم')}: {new Date(c.createdAt).toLocaleDateString()}</span>
                            <span>
                              {t('admin.cust_last_login', 'آخر دخول')}:{' '}
                              {c.lastLoginAt ? new Date(c.lastLoginAt).toLocaleDateString() : t('admin.cust_never', 'لم يدخل بعد')}
                            </span>
                            {c.lastSeenAt && (
                              <span className={c.online ? 'text-emerald-300/80' : ''}>
                                {t('admin.cust_last_seen', 'آخر نشاط')}:{' '}
                                {c.online
                                  ? t('admin.cust_online', 'متصل الآن')
                                  : new Date(c.lastSeenAt).toLocaleString()}
                              </span>
                            )}
                            {/* What this account did on the site, not only what
                                it bought — days here, pages read, and where. */}
                            {c.visitDays > 0 && (
                              <span>
                                {t('admin.cust_visit_days', 'زار في {{d}} يوم · {{v}} صفحة', { d: c.visitDays, v: c.pageViews })}
                              </span>
                            )}
                            {c.device && <span>{c.device === 'mobile' ? '📱' : '💻'}</span>}
                            {c.lang && <span className="uppercase" dir="ltr">{c.lang}</span>}
                            {c.lastPages?.length > 0 && (
                              <span className="text-white/30 truncate max-w-[45%]" dir="ltr" title={c.lastPages.join(' → ')}>
                                {c.lastPages.join(' → ')}
                              </span>
                            )}
                            {c.recentLogins?.length > 1 && (
                              <span
                                className="text-white/35"
                                title={c.recentLogins.map((d: string) => new Date(d).toLocaleString()).join('\n')}
                              >
                                {t('admin.cust_login_times', 'آخر الدخولات: {{list}}', {
                                  list: c.recentLogins
                                    .slice(0, 3)
                                    .map((d: string) => new Date(d).toLocaleDateString())
                                    .join(' · '),
                                })}
                              </span>
                            )}
                            {/* Counting started the day this was added, so a
                                zero means "not since then", not "never". */}
                            {c.loginCount > 0 && <span>{t('admin.cust_logins', 'مرات الدخول')}: {c.loginCount}</span>}
                          </div>

                          {/* Writing to this person, and whether they read it. */}
                          <button
                            type="button"
                            onClick={() => openThread(c)}
                            className="mt-2 w-full flex items-center justify-center gap-2 px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 font-arabic text-[11px] text-white/70 transition"
                          >
                            ✉️ {t('admin.cust_message', 'رسالة')}
                            {!!msgCounts[c._id]?.waitingOnUs && (
                              <span className="px-1.5 rounded-full bg-red-500 text-white text-[10px] font-bold">
                                {msgCounts[c._id].waitingOnUs}
                              </span>
                            )}
                            {!!msgCounts[c._id]?.unreadByThem && (
                              <span
                                className="px-1.5 rounded-full bg-amber-500/25 text-amber-200 text-[10px]"
                                title={t('admin.cust_unread_by_them', 'أرسلتها ولسا ما فتحها')}
                              >
                                {t('admin.cust_not_opened', 'ما فتحها')}
                              </span>
                            )}
                          </button>

                          {threadFor && (threadFor._id || threadFor.id) === c._id && (
                            <div className="mt-2 p-3 rounded-2xl bg-white/5 border border-white/10">
                              {thread === null ? (
                                <p className="font-arabic text-white/40 text-[11px]">{t('common.loading', 'جاري التحميل…')}</p>
                              ) : thread.length === 0 ? (
                                <p className="font-arabic text-white/40 text-[11px]">{t('admin.msg_none_yet', 'ما في رسائل مع هالعميل بعد.')}</p>
                              ) : (
                                <div className="space-y-2 max-h-56 overflow-y-auto mb-2">
                                  {thread.map((m: any) => (
                                    <div
                                      key={m.id}
                                      className={`p-2 rounded-xl ${m.fromAdmin ? 'bg-gold-500/10 border border-gold-500/20' : 'bg-white/10'}`}
                                    >
                                      <p className="font-arabic text-white/85 text-[12px] whitespace-pre-wrap">{m.body}</p>
                                      <p className="font-arabic text-white/35 text-[10px] mt-1">
                                        {m.fromAdmin ? t('admin.msg_you', 'أنت') : c.name}
                                        {' · '}
                                        {new Date(m.createdAt).toLocaleString()}
                                        {m.fromAdmin && (
                                          <span className={m.readAt ? ' text-emerald-300/70' : ' text-white/30'}>
                                            {' · '}
                                            {m.readAt
                                              ? t('admin.msg_read', 'قرأها ✓')
                                              : t('admin.msg_unread', 'لسا ما فتحها')}
                                          </span>
                                        )}
                                      </p>
                                    </div>
                                  ))}
                                </div>
                              )}
                              <textarea
                                value={threadBody}
                                onChange={(e) => setThreadBody(e.target.value)}
                                rows={2}
                                placeholder={t('admin.msg_placeholder', 'اكتب رسالة لهالعميل…')}
                                className="w-full px-2.5 py-1.5 rounded-xl bg-white/10 border border-white/15 text-white text-[11px] font-arabic placeholder:text-white/30"
                              />
                              <button
                                type="button"
                                onClick={sendThreadMessage}
                                disabled={!threadBody.trim() || threadBusy}
                                className="mt-1.5 w-full px-3 py-1.5 rounded-xl bg-gold-500 text-[#0a1628] font-arabic font-bold text-[11px] disabled:opacity-40"
                              >
                                {threadBusy ? t('admin.msg_sending', 'جاري الإرسال...') : t('admin.msg_send', 'إرسال')}
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            ) : tab === 'messages' ? (
              <div>
                {/* The messenger: conversations with people who have an
                    account. Kept above the contact-form list because these can
                    be answered here — a contact-form message can only be read. */}
                <div className="flex items-center justify-between mb-3">
                  <h3 className="font-arabic font-bold text-white text-lg">
                    💬 {t('admin.chats_title', 'محادثات العملاء')}
                  </h3>
                  <div className="flex items-center gap-2">
                    {!!convos?.some((c) => c.waitingOnUs > 0) && (
                      <span className="px-2 py-0.5 rounded-full bg-red-500 text-white text-[11px] font-bold font-arabic">
                        {t('admin.chats_waiting', '{{n}} بانتظار ردك', { n: convos.filter((c) => c.waitingOnUs > 0).length })}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => setNewChatOpen((v) => !v)}
                      className="px-3 py-1.5 rounded-xl bg-gold-500/15 border border-gold-500/30 text-gold-300 font-arabic text-[11px] font-bold hover:bg-gold-500/25 transition"
                    >
                      ✚ {t('admin.chat_new', 'محادثة جديدة')}
                    </button>
                  </div>
                </div>

                {/* Write to anyone with an account, not only people who wrote
                    to us first. */}
                {newChatOpen && (
                  <div className="mb-3 p-3 rounded-2xl bg-white/5 border border-white/10">
                    <select
                      defaultValue=""
                      onChange={(e) => e.target.value && startChatWith(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-xl bg-white/10 border border-white/15 text-white text-[11px] font-arabic"
                    >
                      <option value="">{t('admin.chat_pick_customer', 'اختر عميل لتبدأ معه محادثة…')}</option>
                      {(customers?.customers || []).map((c: any) => (
                        <option key={c._id || c.id} value={c._id || c.id} className="bg-[#0a1628]">
                          {c.name} — {c.email}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="grid gap-3 lg:grid-cols-[300px_minmax(0,1fr)] mb-8">
                  {/* Left: every conversation, newest first. */}
                  <div className="space-y-1.5 max-h-[28rem] overflow-y-auto">
                    {convos === null ? (
                      <p className="font-arabic text-white/40 text-xs p-3">{t('common.loading', 'جاري التحميل…')}</p>
                    ) : convos.length === 0 ? (
                      <p className="font-arabic text-white/40 text-xs p-3">
                        {t('admin.chats_none', 'ما في محادثات بعد. ابعت رسالة من تبويب العملاء لتبلّش وحدة.')}
                      </p>
                    ) : (
                      convos.map((c) => (
                        <button
                          key={c.userId}
                          type="button"
                          onClick={() => openConversation(c)}
                          className={`w-full text-right p-2.5 rounded-xl border transition ${
                            openConvo?.userId === c.userId
                              ? 'bg-gold-500/15 border-gold-500/40'
                              : 'bg-white/5 border-white/10 hover:border-white/25'
                          }`}
                        >
                          <div className="flex items-center gap-2">
                            <span className="font-arabic font-bold text-white text-xs truncate">{c.name}</span>
                            {c.waitingOnUs > 0 && (
                              <span className="min-w-4 h-4 px-1 rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center">
                                {c.waitingOnUs}
                              </span>
                            )}
                            <span className="ms-auto font-arabic text-white/30 text-[10px] shrink-0">
                              {new Date(c.lastAt).toLocaleDateString()}
                            </span>
                          </div>
                          <p className="font-arabic text-white/45 text-[11px] truncate mt-0.5">
                            {c.lastFromAdmin ? `${t('admin.msg_you', 'أنت')}: ` : ''}{c.lastBody}
                          </p>
                        </button>
                      ))
                    )}
                  </div>

                  {/* Right: the open conversation. */}
                  <div className="glass-card p-3 flex flex-col min-h-[18rem]">
                    {!openConvo ? (
                      <p className="font-arabic text-white/35 text-xs m-auto">
                        {t('admin.chats_pick', 'اختر محادثة لتقرأها وترد عليها')}
                      </p>
                    ) : (
                      <>
                        <div className="flex items-center justify-between pb-2 mb-2 border-b border-white/10">
                          <div className="min-w-0">
                            <p className="font-arabic font-bold text-white text-sm truncate">{openConvo.name}</p>
                            <p className="font-arabic text-white/35 text-[11px] truncate" dir="ltr">{openConvo.email}</p>
                          </div>
                          <button
                            onClick={() => { setOpenConvo(null); setThread(null); }}
                            className="text-white/40 hover:text-white/80 text-xs font-arabic"
                          >
                            {t('common.close', 'إغلاق')}
                          </button>
                        </div>

                        <div className="flex-1 space-y-2 overflow-y-auto max-h-72 mb-2">
                          {thread === null ? (
                            <p className="font-arabic text-white/40 text-[11px]">{t('common.loading', 'جاري التحميل…')}</p>
                          ) : (
                            thread.map((m: any) => (
                              <div
                                key={m.id}
                                className={`p-2 rounded-xl max-w-[85%] ${
                                  m.fromAdmin
                                    ? 'bg-gold-500/15 border border-gold-500/25 ms-auto'
                                    : 'bg-white/10 me-auto'
                                }`}
                              >
                                <p className="font-arabic text-white/85 text-[12px] whitespace-pre-wrap">{m.body}</p>
                                {/* The book this message is about, if it came
                                    with one. Saying "here is your book" is only
                                    useful if the book is next to the words. */}
                                {m.book && (
                                  <Link
                                    to={m.book.isColoring ? `/book/${m.book.id}?view=coloring` : `/book/${m.book.id}`}
                                    className="mt-1.5 flex items-center gap-2 p-1.5 rounded-lg bg-black/20 border border-white/10 hover:border-gold-500/40 transition"
                                  >
                                    {m.book.cover && (
                                      <img src={objectPathToUrl(m.book.cover)} alt="" className="w-8 h-8 rounded object-cover" />
                                    )}
                                    <span className="font-arabic text-white/70 text-[11px] truncate">
                                      {m.book.isColoring ? '🖍️ ' : '📖 '}
                                      {m.book.childName}
                                    </span>
                                  </Link>
                                )}
                                <p className="font-arabic text-white/30 text-[10px] mt-1">
                                  {/* Who on the team answered. The customer
                                      never sees this — to them the shop is one
                                      voice — but the team needs to tell their
                                      own replies from a colleague's. */}
                                  {m.fromAdmin && m.adminName ? `${m.adminName} · ` : ''}
                                  {new Date(m.createdAt).toLocaleString()}
                                  {m.fromAdmin && (
                                    <span className={m.readAt ? ' text-emerald-300/70' : ''}>
                                      {' · '}{m.readAt ? t('admin.msg_read', 'قرأها ✓') : t('admin.msg_unread', 'لسا ما فتحها')}
                                    </span>
                                  )}
                                  {/* Whether the nudge email actually left. A
                                      customer who never got one looks exactly
                                      like a customer ignoring you. */}
                                  {m.fromAdmin && m.emailed === false && (
                                    <span className="text-red-300/80" title={m.emailReason || ''}>
                                      {' · '}{t('admin.msg_mail_failed', 'الإيميل ما انبعت ✕')}
                                    </span>
                                  )}
                                  {m.fromAdmin && m.emailed === true && (
                                    <span className="text-white/35">
                                      {' · '}{t('admin.msg_mail_sent', 'انبعت إيميل ✉')}
                                    </span>
                                  )}
                                </p>
                              </div>
                            ))
                          )}
                        </div>

                        <div className="flex gap-2 items-end">
                          {/* A textarea, not an input: a message longer than a
                              greeting has paragraphs in it, and a single-line
                              input silently swallowed every line break — the
                              first two real messages went out as one run-on
                              blob. Enter still sends, shift+Enter breaks the
                              line, and the box grows to three rows. */}
                          <textarea
                            value={threadBody}
                            onChange={(e) => setThreadBody(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && !e.shiftKey) {
                                e.preventDefault();
                                if (threadBody.trim()) sendThreadMessage();
                              }
                            }}
                            rows={3}
                            placeholder={t('admin.msg_placeholder', 'اكتب رسالة لهالعميل… (shift+Enter لسطر جديد)')}
                            className="flex-1 px-3 py-2 rounded-xl bg-white/10 border border-white/15 text-white text-xs font-arabic placeholder:text-white/30 resize-y"
                          />
                          <button
                            type="button"
                            onClick={sendThreadMessage}
                            disabled={!threadBody.trim() || threadBusy}
                            className="px-4 py-2 rounded-xl bg-gold-500 text-[#0a1628] font-arabic font-bold text-xs disabled:opacity-40"
                          >
                            {threadBusy ? '…' : t('admin.msg_send', 'إرسال')}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between mb-4">
                  <h3 className="font-arabic font-bold text-white text-lg">✉️ {t('admin.contact_form_title', 'رسائل نموذج التواصل')}</h3>
                  {/* The number that matters is how many still need you, not
                      how many have ever arrived. */}
                  <div className="flex items-center gap-2">
                    {unhandledMessages > 0 && (
                      <span className="px-2 py-0.5 rounded-full bg-amber-500 text-dark-900 text-[11px] font-black font-arabic">
                        {t('admin.msgs_unhandled', '{{n}} بانتظار الرد', { n: unhandledMessages })}
                      </span>
                    )}
                    <span className="font-arabic text-white/40 text-sm" dir="ltr">{messages.length}</span>
                  </div>
                </div>
                {messages.length === 0 ? (
                  <p className="font-arabic text-white/50 text-sm py-10 text-center">{t('admin.no_messages', 'لا توجد رسائل بعد')}</p>
                ) : (
                  <div className="flex flex-col gap-3">
                    {messages.map((m) => (
                      <div
                        key={m._id}
                        onClick={() => openCustomer(m.email)}
                        className={`rounded-2xl p-4 cursor-pointer border transition-all ${
                          m.isRead
                            ? 'bg-dark-700/20 border-white/5 opacity-60 hover:opacity-100'
                            : 'bg-dark-700/50 border-amber-500/25 hover:border-gold-500/40 hover:bg-dark-700'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="font-arabic font-bold text-white text-sm">
                              {m.name}{m.subject ? <span className="text-gold-500"> · {m.subject}</span> : null}
                            </div>
                            <div className="font-arabic text-white/50 text-xs mt-0.5 flex flex-wrap gap-x-3">
                              <a href={`mailto:${m.email}`} onClick={(e) => e.stopPropagation()} className="hover:text-gold-500">{m.email}</a>
                              {m.phone ? <a href={`tel:${m.phone}`} onClick={(e) => e.stopPropagation()} className="hover:text-gold-500" dir="ltr">{m.phone}</a> : null}
                              {m.createdAt ? <span>{new Date(m.createdAt).toLocaleString()}</span> : null}
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="hidden sm:flex items-center gap-1 text-gold-500/80 text-xs font-arabic">
                              <Eye className="w-3.5 h-3.5" /> {t('admin.view_account', 'عرض الحساب')}
                            </span>
                            {/* Makes isRead mean something. Until this existed
                                the flag was written by the model and read by
                                nobody, so a message you answered last month
                                looked exactly as urgent as one from an hour
                                ago. A toggle, not a one-way switch — a mis-tap
                                you cannot undo makes people stop ticking. */}
                            <button
                              onClick={(e) => { e.stopPropagation(); toggleMessageRead(m._id, !m.isRead); }}
                              title={m.isRead
                                ? t('admin.msg_mark_unread', 'رجّعها لقائمة الانتظار')
                                : t('admin.msg_mark_read', 'علّمها: تم الرد')}
                              className={`flex items-center gap-1 px-2 py-1 rounded-lg border font-arabic text-[11px] font-bold transition-colors ${
                                m.isRead
                                  ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                                  : 'bg-white/5 border-white/15 text-white/50 hover:border-emerald-500/40 hover:text-emerald-300'
                              }`}
                            >
                              <CheckCircle className="w-3.5 h-3.5" />
                              {m.isRead ? t('admin.msg_handled', 'تم الرد') : t('admin.msg_mark', 'علّمها')}
                            </button>
                            <button onClick={(e) => { e.stopPropagation(); handleDeleteMessage(m._id); }} aria-label={t('admin.delete', 'حذف')} className="text-white/40 hover:text-red-400">
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                        <p className="font-arabic text-white/80 text-sm mt-2 whitespace-pre-wrap leading-relaxed">{m.message}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : tab === 'team' ? (
              <div>
                <h2 className="font-arabic font-bold text-xl text-white mb-1">{t('admin.team_title')}</h2>

                {/* What "admin" actually means, before you grant it.
                    This is the most consequential button in the panel — it hands
                    over every customer's name, email, phone and address, the
                    prices, and the button that spends real money at the printer
                    — and the form said only "they will become an admin". */}
                <div className="mb-5 p-3 rounded-2xl bg-red-500/[0.07] border border-red-500/25">
                  <p className="font-arabic font-black text-red-300 text-sm mb-1.5">
                    ⚠️ {t('admin.team_grants_title', 'المشرف يحصل على كل شيء')}
                  </p>
                  <ul className="font-arabic text-white/60 text-[11px] leading-relaxed space-y-0.5 list-disc ps-4">
                    <li>{t('admin.team_grant_customers', 'أسماء العملاء وبريدهم وهواتفهم وعناوينهم، وصور أطفالهم')}</li>
                    <li>{t('admin.team_grant_money', 'إرسال الكتب إلى المطبعة — وهذا يصرف مالاً حقيقياً')}</li>
                    <li>{t('admin.team_grant_prices', 'تغيير الأسعار والباقات وأكواد الخصم')}</li>
                    <li>{t('admin.team_grant_remove', 'إزالة أي مشرف آخر — بما فيهم أنت')}</li>
                  </ul>
                  <p className="font-arabic text-white/35 text-[10px] mt-1.5">
                    {t('admin.team_grants_note', 'لا توجد صلاحيات جزئية بعد: إما مشرف كامل أو عميل عادي.')}
                  </p>
                </div>

                <div className="bg-dark-700/50 p-5 rounded-2xl border border-white/5 mb-8">
                  <h3 className="font-arabic text-gold-500 font-bold mb-4 flex items-center gap-2">
                    <UserPlus className="w-4 h-4" /> {t('admin.add_new_admin')}
                  </h3>
                  {/* Promote an existing account to admin by email — no password
                      needed (they keep the one they signed up with). */}
                  <form onSubmit={handleAddAdmin} className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-4 items-end">
                    <div>
                      <label className="block font-arabic text-white/70 text-xs mb-1">{t('admin.email')}</label>
                      <input type="email" dir="ltr" className="magic-input w-full" placeholder="name@example.com" value={adminForm.email} onChange={e => setAdminForm({ ...adminForm, email: e.target.value })} required />
                    </div>
                    <MagicButton type="submit" isLoading={isAddingAdmin}>{t('admin.add_admin_btn')}</MagicButton>
                  </form>
                  <p className="font-arabic text-white/40 text-xs mt-2">{t('admin.add_admin_hint', 'أدخل بريد شخص لديه حساب بالفعل، وسيصبح مشرفاً.')}</p>
                </div>

                <div className="space-y-3">
                  {team.map((admin) => {
                    // An account nobody has used in a month still holds every
                    // permission listed above. Worth seeing next to the name.
                    const seen = admin.lastSeenAt || admin.lastLoginAt;
                    const daysIdle = seen
                      ? Math.floor((Date.now() - new Date(seen).getTime()) / 86400000)
                      : null;
                    const dormant = daysIdle !== null && daysIdle >= 14;
                    const isYou = String(admin._id) === String((user as any)?.id);
                    return (
                    <div key={admin._id} className={`flex items-center justify-between p-4 bg-white/5 rounded-xl border ${dormant ? 'border-amber-500/30' : 'border-white/10'}`}>
                      <div className="min-w-0">
                        <div className="font-arabic text-white font-bold flex items-center gap-2 flex-wrap">
                          {admin.name}
                          {isYou && (
                            <span className="px-1.5 py-0.5 rounded bg-white/10 text-white/60 text-[10px] font-arabic">
                              {t('admin.team_you', 'أنت')}
                            </span>
                          )}
                          {/* How they get in — a Google account is only as safe
                              as that Google account. */}
                          <span className="px-1.5 py-0.5 rounded bg-white/5 text-white/40 text-[10px] font-arabic">
                            {admin.googleId ? t('admin.team_via_google', 'دخول Google') : t('admin.team_via_password', 'كلمة سر')}
                          </span>
                        </div>
                        <div className="font-sans text-white/50 text-xs" dir="ltr">{admin.email}</div>
                        <div className={`font-arabic text-[11px] mt-0.5 ${dormant ? 'text-amber-300' : 'text-white/35'}`}>
                          {daysIdle === null
                            ? t('admin.team_never_seen', 'لم يدخل بعد')
                            : daysIdle === 0
                              ? t('admin.team_today', 'نشط اليوم')
                              : t('admin.team_idle', 'آخر نشاط قبل {{n}} يوم', { n: daysIdle })}
                          {dormant && ` — ${t('admin.team_dormant', 'حساب خامل ويملك كل الصلاحيات')}`}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <div className="px-3 py-1 bg-red-500/20 text-red-400 text-xs font-bold rounded-lg">{t('admin.admin_role')}</div>
                        {String(admin._id) !== String((user as any)?.id) && (
                          <button
                            onClick={() => handleRemoveAdmin(admin._id, admin.name)}
                            title={t('admin.remove_admin', 'إزالة من الفريق')}
                            aria-label={t('admin.remove_admin', 'إزالة من الفريق')}
                            className="w-8 h-8 rounded-lg flex items-center justify-center text-white/40 hover:text-red-400 hover:bg-red-500/10 transition-colors"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                    );
                  })}
                </div>
              </div>
            ) : tab === 'pricing' ? (
              <div>
                <h2 className="font-arabic font-bold text-xl text-white mb-1">{t('admin.pricing_title')}</h2>
                <p className="font-arabic text-white/35 text-[11px] mb-4">
                  {t('admin.pricing_sales_note', 'المبيعات تحت كل باقة من الطلبات المدفوعة، بدون حسابات المدراء.')}
                </p>
                <div className="space-y-2">
                  {settings.bookPackages.map((pkg: any, index: number) => (
                    /* One compact row per package — name, price, description and
                       the visibility pill inline, matching Stories & Themes. */
                    <div key={pkg.id} className="px-3 py-2 bg-white/5 rounded-xl border border-white/10">
                      {/* What this package has actually done, above the form
                          that sets its price — the two belong together. */}
                      {(() => {
                        const sold = packageSales[pkg.id];
                        const share = sold && packageRevenueTotal
                          ? Math.round((sold.revenue / packageRevenueTotal) * 100)
                          : 0;
                        return (
                          <div className="flex flex-wrap items-center gap-2 mb-2 pb-2 border-b border-white/5">
                            <span className="font-arabic font-black text-white text-sm">{pkg.label || pkg.id}</span>
                            {sold ? (
                              <>
                                <span className="font-arabic text-emerald-300 text-xs font-bold" dir="ltr">
                                  {sold.revenue}₪
                                </span>
                                <span className="font-arabic text-white/40 text-[11px]">
                                  {t('admin.pkg_sold', '{{n}} مبيعات', { n: sold.n })}
                                </span>
                                {/* A bar, because "84%" and "7%" do not feel
                                    different until you can see them. */}
                                <span className="h-1.5 flex-1 min-w-[60px] max-w-[160px] rounded-full bg-white/10 overflow-hidden">
                                  <span className="block h-full bg-emerald-400/70" style={{ width: `${share}%` }} />
                                </span>
                                <span className="font-arabic text-white/30 text-[10px]" dir="ltr">{share}%</span>
                              </>
                            ) : (
                              <span className="font-arabic text-amber-300 text-[11px] font-bold">
                                {pkg.hidden
                                  ? t('admin.pkg_never_sold_hidden', 'لم تُبَع — وهي مخفية')
                                  : t('admin.pkg_never_sold', 'معروضة للعملاء ولم تُبَع ولا مرة')}
                              </span>
                            )}
                          </div>
                        );
                      })()}
                      <div className="flex flex-wrap items-center gap-1.5">
                      <input
                        type="text"
                        className="magic-input flex-1 min-w-[130px] sm:max-w-[190px] !py-1.5 text-sm"
                        title={t('admin.name')}
                        // Labelled like the EN/עב boxes beside it, because this
                        // one is the ARABIC name — it used to be titled just
                        // "Name" while DISPLAYING whatever language the dash was
                        // in and SAVING into the Arabic field. Editing it in
                        // Hebrew therefore overwrote the Arabic: 'ملف صوتي
                        // (Audio)' became '(Audio)', the leftover of the Hebrew
                        // 'קובץ שמע (Audio)' with the Hebrew words removed.
                        placeholder="ع"
                        dir="rtl"
                        value={pkg.label || ''}
                        onChange={(e) => {
                          const newPkgs = [...settings.bookPackages];
                          newPkgs[index].label = e.target.value;
                          setSettings({ ...settings, bookPackages: newPkgs });
                        }}
                      />
                      {/* EN / HE names. The main field above is the Arabic the
                          owner types; without these two, a rename never reached
                          an English or Hebrew customer. Blank = use the built-in
                          translation, so leaving them empty changes nothing. */}
                      {(['en', 'he'] as const).map((lng) => (
                        <input
                          key={lng}
                          type="text"
                          className="magic-input flex-1 min-w-[72px] max-w-[104px] !py-1.5 text-sm"
                          title={lng === 'en' ? t('admin.name_en', 'الاسم بالإنجليزية') : t('admin.name_he', 'الاسم بالعبرية')}
                          placeholder={lng === 'en' ? 'EN' : 'עב'}
                          value={pkg.titles?.[lng] || ''}
                          onChange={(e) => {
                            const newPkgs = [...settings.bookPackages];
                            newPkgs[index] = { ...newPkgs[index], titles: { ...(newPkgs[index].titles || {}), [lng]: e.target.value } };
                            setSettings({ ...settings, bookPackages: newPkgs });
                          }}
                        />
                      ))}
                      <input
                        type="number"
                        className="magic-input flex-1 min-w-[70px] max-w-[86px] !py-1.5 text-sm text-center"
                        title={t('admin.price_sar')}
                        value={pkg.price}
                        onChange={(e) => {
                          const newPkgs = [...settings.bookPackages];
                          newPkgs[index].price = Number(e.target.value);
                          setSettings({ ...settings, bookPackages: newPkgs });
                        }}
                      />
                      {/* EN / HE descriptions — same rule as the names: blank
                          falls back to the built-in translation. */}
                      {(['en', 'he'] as const).map((lng) => (
                        <input
                          key={`desc-${lng}`}
                          type="text"
                          className="magic-input flex-1 min-w-[110px] max-w-[170px] !py-1.5 text-sm"
                          title={lng === 'en' ? t('admin.desc_en', 'الوصف بالإنجليزية') : t('admin.desc_he', 'الوصف بالعبرية')}
                          placeholder={lng === 'en' ? 'EN desc' : 'עב תיאור'}
                          value={pkg.descriptions?.[lng] || ''}
                          onChange={(e) => {
                            const newPkgs = [...settings.bookPackages];
                            newPkgs[index] = { ...newPkgs[index], descriptions: { ...(newPkgs[index].descriptions || {}), [lng]: e.target.value } };
                            setSettings({ ...settings, bookPackages: newPkgs });
                          }}
                        />
                      ))}
                      <input
                        type="text"
                        className="magic-input flex-[2] min-w-[150px] !py-1.5 text-sm"
                        title={t('admin.description')}
                        placeholder={t('admin.description')}
                        value={getLocalizedPkgDesc(pkg)}
                        onChange={(e) => {
                          const newPkgs = [...settings.bookPackages];
                          newPkgs[index].desc = e.target.value;
                          setSettings({ ...settings, bookPackages: newPkgs });
                        }}
                      />
                      {/* Hide this package from customers (Step 2 & 3) */}
                      <label
                        className={`flex items-center gap-1 px-2 py-1 rounded-lg font-arabic text-xs cursor-pointer border transition-colors ${pkg.hidden ? 'bg-white/5 text-white/50 border-white/10' : 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'}`}
                        title={pkg.hidden ? t('admin.pkg_hidden', 'مخفية عن العملاء (اضغط للإظهار)') : t('admin.pkg_visible', 'ظاهرة للعملاء (اضغط للإخفاء)')}
                      >
                        <input
                          type="checkbox"
                          className="accent-emerald-500"
                          checked={!pkg.hidden}
                          onChange={(e) => {
                            const newPkgs = [...settings.bookPackages];
                            newPkgs[index].hidden = !e.target.checked;
                            setSettings({ ...settings, bookPackages: newPkgs });
                          }}
                        />
                        {pkg.hidden ? t('admin.pkg_hidden_short', 'مخفية') : t('admin.pkg_visible_short', 'ظاهرة')}
                      </label>
                      </div>
                    </div>
                  ))}

                  {/* Home + About trust counters. Both pages read one source,
                      so what is set here is what the whole site says. */}
                  <div className="mt-8 p-4 bg-white/5 rounded-xl border border-white/10">
                    <h3 className="font-arabic font-bold text-white mb-1">{t('admin.home_stats_title', 'أرقام الصفحة الرئيسية')}</h3>
                    <p className="font-arabic text-white/40 text-xs mb-4">
                      {t('admin.home_stats_hint2', 'تظهر في الصفحة الرئيسية وصفحة «من نحن». اتركه فارغاً ليعرض الرقم الحقيقي تلقائياً — أو اكتب رقماً ليظهر بدلاً منه.')}
                    </p>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      {[
                        { key: 'pictures', label: t('hero.stats_pictures'), real: liveStats?.pictures },
                        { key: 'illustratedBooks', label: t('hero.stats_illustrated_books'), real: liveStats?.illustrated },
                        { key: 'readyStories', label: t('hero.stats_ready_stories'), real: liveStats?.ready },
                        { key: 'rating', label: t('hero.stats_rating'), real: liveStats?.languages },
                      ].map((s) => {
                        const override = String(settings.homeStats?.[s.key] ?? '');
                        return (
                          <div key={s.key}>
                            <label className="block font-arabic text-white/70 text-xs mb-1">{s.label}</label>
                            <input
                              type="text"
                              dir="ltr"
                              className="magic-input w-full text-center"
                              placeholder={s.real != null ? String(s.real) : '—'}
                              value={override}
                              onChange={(e) => setSettings({ ...settings, homeStats: { ...(settings.homeStats || {}), [s.key]: e.target.value } })}
                            />
                            {/* The real figure stays visible whatever is published,
                                so the owner is never the last to know what the
                                shop has actually done. */}
                            <p className={`font-arabic text-[10px] mt-1 text-center ${override.trim() ? 'text-gold-500/70' : 'text-white/30'}`}>
                              {override.trim()
                                ? t('admin.stat_overridden', 'الحقيقي: {{n}}', { n: s.real ?? '—' })
                                : t('admin.stat_auto', 'تلقائي: {{n}}', { n: s.real ?? '—' })}
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  </div>


                  {/* Where a customer sends money when they pay by transfer.
                      Empty until the owner types his own details, and the
                      option stays hidden from customers until then — a wrong
                      account number here would send real money to a stranger,
                      so nothing is guessed or pre-filled. */}
                  <div className="mt-8 p-4 bg-white/5 rounded-xl border border-white/10">
                    <div className="flex items-center justify-between gap-3 mb-1 flex-wrap">
                      <h3 className="font-arabic font-bold text-white">{t('admin.transfer_title', 'الدفع بالتحويل (Bit / بنك)')}</h3>
                      <label className="flex items-center gap-2 font-arabic text-white/70 text-xs cursor-pointer">
                        <input
                          type="checkbox"
                          checked={!!settings.transferPayment?.enabled}
                          onChange={(e) => saveTransfer({ ...(settings.transferPayment || {}), enabled: e.target.checked })}
                        />
                        {t('admin.transfer_enable', 'أظهره للعملاء')}
                      </label>
                    </div>
                    <p className="font-arabic text-white/40 text-xs mb-4">
                      {t('admin.transfer_hint', 'يحوّل العميل المبلغ بنفسه، ثم تؤكّد أنت وصوله من زر «تأكيد الدفع» في الطلب. لن يظهر الخيار للعملاء قبل تعبئة رقم Bit أو رقم الحساب.')}
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {[
                        { key: 'bitPhone', label: t('admin.transfer_bit', 'رقم Bit'), ltr: true },
                        { key: 'accountHolder', label: t('admin.transfer_holder', 'اسم صاحب الحساب'), ltr: false },
                        { key: 'bankName', label: t('admin.transfer_bank', 'اسم البنك'), ltr: false },
                        { key: 'bankBranch', label: t('admin.transfer_branch', 'رقم الفرع'), ltr: true },
                        { key: 'bankAccount', label: t('admin.transfer_account', 'رقم الحساب'), ltr: true },
                      ].map((f) => (
                        <div key={f.key}>
                          <label className="block font-arabic text-white/70 text-xs mb-1">{f.label}</label>
                          <input
                            type="text"
                            dir={f.ltr ? 'ltr' : undefined}
                            className="magic-input w-full"
                            value={(settings.transferPayment || {})[f.key] || ''}
                            onChange={(e) => setSettings({ ...settings, transferPayment: { ...(settings.transferPayment || {}), [f.key]: e.target.value } })}
                          />
                        </div>
                      ))}
                    </div>
                    <div className="mt-3">
                      <label className="block font-arabic text-white/70 text-xs mb-1">{t('admin.transfer_note', 'ملاحظة للعميل (اختياري)')}</label>
                      <input
                        type="text"
                        className="magic-input w-full"
                        value={settings.transferPayment?.note || ''}
                        onChange={(e) => setSettings({ ...settings, transferPayment: { ...(settings.transferPayment || {}), note: e.target.value } })}
                      />
                    </div>
                    {/* Its own button. These fields used to be committed only
                        by «حفظ أسعار الباقات» further down, which no one would
                        read as "save my bank details". */}
                    <MagicButton
                      onClick={() => saveTransfer({ ...(settings.transferPayment || {}) })}
                      className="mt-4"
                    >
                      {t('admin.transfer_save', 'حفظ بيانات التحويل')}
                    </MagicButton>
                  </div>

                  <MagicButton onClick={() => saveSettings(settings)} className="mt-4">{t('admin.save_pricing')}</MagicButton>
                </div>
              </div>
            ) : tab === 'coupons' ? (
              <div>
                {/* One heading, not two. The page said "أكواد الخصم" twice with
                    two different hints under it. */}
                <h2 className="font-arabic font-bold text-xl text-white mb-1">{t('admin.tab_coupons', 'أكواد الخصم')}</h2>
                <p className="font-arabic text-white/45 text-xs mb-5 max-w-2xl leading-relaxed">
                  {t('admin.coupons_page_hint', 'أنشئ كود خصم: الاسم، نسبة الخصم، وعدد مرات الاستخدام. الكود يعمل في صفحة الدفع مباشرة.')}
                </p>

                {(() => {
                  const coupons: any[] = settings.coupons || [];
                  const setCouponAt = (i: number, patch: any) => {
                    const next = [...coupons];
                    next[i] = { ...next[i], ...patch };
                    setSettings({ ...settings, coupons: next });
                  };
                  const isFree = (c: any) => c.type === 'percent' && Number(c.value) >= 100;
                  const isSpent = (c: any) => Number(c.maxUses) > 0 && (Number(c.usedCount) || 0) >= Number(c.maxUses);
                  const live = coupons.filter((c) => c.active !== false && !isSpent(c));
                  // The combination the hint warns about, made visible: a free
                  // book with no limit is an open tab at ~₪130 a time.
                  const risky = coupons.filter((c) => isFree(c) && c.active !== false && !(Number(c.maxUses) > 0));

                  return (
                    <>
                      {/* Summary strip — what is actually live right now */}
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-4" dir="rtl">
                        {[
                          { n: coupons.length, l: t('admin.coupons_stat_total', 'كود'), tone: 'text-white' },
                          { n: live.length, l: t('admin.coupons_stat_live', 'فعّال الآن'), tone: 'text-emerald-300' },
                          { n: coupons.filter(isSpent).length, l: t('admin.coupons_stat_spent', 'انتهى'), tone: 'text-white/40' },
                          { n: risky.length, l: t('admin.coupons_stat_risky', 'مجاني بلا حد'), tone: risky.length ? 'text-red-300' : 'text-white/40' },
                        ].map((s, i) => (
                          <div key={i} className="rounded-xl bg-white/5 border border-white/10 px-3 py-2 text-center">
                            <div className={`font-arabic font-black text-lg ${s.tone}`} dir="ltr">{s.n}</div>
                            <div className="font-arabic text-white/40 text-[10px]">{s.l}</div>
                          </div>
                        ))}
                      </div>

                      {risky.length > 0 && (
                        <div className="mb-4 px-3 py-2 rounded-xl bg-red-500/10 border border-red-500/30 font-arabic text-red-200 text-xs leading-relaxed">
                          ⚠️ {t('admin.coupons_risky_warn', 'لديك كود مجاني بلا حدّ للاستخدام. كل استخدام كتاب حقيقي بتكلفة حقيقية — ضع رقماً في خانة «عدد الاستخدامات».')}
                        </div>
                      )}

                      {coupons.length === 0 && (
                        <div className="rounded-2xl border border-dashed border-white/15 px-6 py-10 text-center mb-4">
                          <div className="text-3xl mb-2">🎟️</div>
                          <p className="font-arabic text-white/60 text-sm font-bold mb-1">
                            {t('admin.coupons_empty', 'لا يوجد أي كود خصم بعد')}
                          </p>
                          <p className="font-arabic text-white/35 text-xs">
                            {t('admin.coupons_empty_hint', 'أضف كوداً ليعمل مباشرةً في صفحة الدفع.')}
                          </p>
                        </div>
                      )}

                      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                        {coupons.map((c: any, i: number) => {
                          const free = isFree(c);
                          const used = Number(c.usedCount) || 0;
                          const cap = Number(c.maxUses) || 0;
                          const spent = isSpent(c);
                          const off = c.active === false;
                          const pct = cap > 0 ? Math.min(100, Math.round((used / cap) * 100)) : 0;
                          const danger = free && !off && cap === 0;
                          return (
                            <div
                              key={i}
                              className={`rounded-2xl border p-3 transition-all ${
                                danger ? 'bg-red-500/[0.07] border-red-500/40'
                                : off || spent ? 'bg-white/[0.03] border-white/10 opacity-70'
                                : 'bg-white/5 border-white/12 hover:border-gold-500/35'}`}
                            >
                              {/* The code itself is the headline */}
                              <div className="flex items-center gap-2 mb-2.5">
                                <input
                                  type="text"
                                  dir="ltr"
                                  placeholder="CODE"
                                  className="magic-input flex-1 !text-base !font-black text-center font-mono uppercase tracking-[0.15em]"
                                  value={c.code || ''}
                                  onChange={(e) => setCouponAt(i, { code: e.target.value.toUpperCase() })}
                                />
                                <span className={`shrink-0 px-2 py-1 rounded-lg font-arabic text-[10px] font-bold border ${
                                  spent ? 'bg-white/10 text-white/50 border-white/15'
                                  : off ? 'bg-white/10 text-white/50 border-white/15'
                                  : 'bg-emerald-500/20 text-emerald-200 border-emerald-400/30'}`}>
                                  {spent ? t('admin.coupon_spent', 'انتهى')
                                    : off ? t('admin.coupon_off', 'موقوف')
                                    : t('admin.coupon_on', 'فعّال')}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => setSettings({ ...settings, coupons: coupons.filter((_: any, j: number) => j !== i) })}
                                  className="shrink-0 p-1.5 rounded-lg text-red-300/70 hover:text-red-300 hover:bg-red-500/10"
                                  title={t('admin.coupon_delete', 'حذف الكود')}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>

                              {/* Labelled fields — three identical unlabelled
                                  boxes was the main thing making this unreadable */}
                              <div className="flex flex-wrap items-end gap-2 mb-2.5">
                                <label className="flex-1 min-w-[130px]">
                                  <span className="block font-arabic text-white/40 text-[10px] mb-1">{t('admin.coupon_kind', 'نوع الخصم')}</span>
                                  <select
                                    className="magic-input w-full font-arabic text-xs"
                                    value={c.type || 'percent'}
                                    onChange={(e) => setCouponAt(i, { type: e.target.value })}
                                  >
                                    <option value="percent" className="bg-[#0a1628]">{t('admin.coupon_percent', 'خصم بالنسبة ٪')}</option>
                                    <option value="freeDelivery" className="bg-[#0a1628]">{t('admin.coupon_free_delivery', 'توصيل مجاني')}</option>
                                  </select>
                                </label>
                                {c.type !== 'freeDelivery' && (
                                  <label className="w-24">
                                    <span className="block font-arabic text-white/40 text-[10px] mb-1">{t('admin.coupon_value_label', 'النسبة ٪')}</span>
                                    <input
                                      type="number" min={0} max={100} dir="ltr"
                                      className="magic-input w-full text-center"
                                      value={c.value ?? 0}
                                      onChange={(e) => setCouponAt(i, { value: Number(e.target.value) })}
                                    />
                                  </label>
                                )}
                                <label className="w-28">
                                  <span className="block font-arabic text-white/40 text-[10px] mb-1">{t('admin.coupon_uses_label', 'عدد الاستخدامات')}</span>
                                  <input
                                    type="number" min={0} dir="ltr"
                                    className="magic-input w-full text-center"
                                    placeholder="∞"
                                    title={t('admin.coupon_max_uses', 'عدد مرات الاستخدام (٠ = بلا حد)')}
                                    value={c.maxUses || ''}
                                    onChange={(e) => setCouponAt(i, { maxUses: Number(e.target.value) || 0 })}
                                  />
                                </label>
                                {free && (
                                  <span className="mb-1 px-2 py-1 rounded-lg bg-emerald-500/20 text-emerald-200 border border-emerald-400/30 font-arabic text-[10px] font-bold">
                                    {t('admin.coupon_is_free', 'مجاني بالكامل')}
                                  </span>
                                )}
                              </div>

                              {/* Usage as a bar: "7 of 10" is a number, a bar is
                                  a glance. */}
                              <div className="mb-2">
                                <div className="flex items-center justify-between mb-1">
                                  <span className={`font-arabic text-[10px] ${spent ? 'text-red-300' : 'text-white/45'}`}>
                                    {cap > 0
                                      ? t('admin.coupon_used_of', 'استُخدم {{n}} من {{m}}', { n: used, m: cap })
                                      : t('admin.coupon_used_n', 'استُخدم {{n}}', { n: used })}
                                  </span>
                                  {used > 0 && (
                                    <button
                                      type="button"
                                      onClick={() => setCouponAt(i, { resetUses: true })}
                                      className="px-1.5 py-0.5 rounded text-[10px] font-arabic text-white/50 hover:text-gold-400 border border-white/10"
                                      title={t('admin.coupon_reset_hint', 'يصفّر العداد عند الحفظ')}
                                    >
                                      {c.resetUses ? t('admin.coupon_will_reset', 'سيُصفّر ↺') : t('admin.coupon_reset', 'صفّر')}
                                    </button>
                                  )}
                                </div>
                                {/* Only meaningful against a cap. An unlimited
                                    code has no "full", and a full bar on one
                                    read as used up — the opposite of the truth. */}
                                {cap > 0 && (
                                  <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                                    <div
                                      className={`h-full rounded-full transition-all ${spent ? 'bg-red-400' : 'bg-gold-500'}`}
                                      style={{ width: `${pct}%` }}
                                    />
                                  </div>
                                )}
                              </div>

                              <label className="flex items-center gap-1.5 font-arabic text-white/60 text-xs cursor-pointer w-fit">
                                <input type="checkbox" checked={c.active !== false} onChange={(e) => setCouponAt(i, { active: e.target.checked })} />
                                {t('admin.coupon_active', 'فعّال')}
                              </label>
                            </div>
                          );
                        })}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 mt-4">
                        <button
                          type="button"
                          onClick={() => setSettings({ ...settings, coupons: [...coupons, { code: '', type: 'percent', value: 100, active: true, maxUses: 1, usedCount: 0 }] })}
                          className="px-3 py-2 rounded-xl bg-magic-500/20 text-magic-200 border border-magic-500/30 font-arabic font-bold text-xs hover:bg-magic-500/30 transition-colors"
                        >
                          + {t('admin.coupon_add', 'أضف كود خصم')}
                        </button>
                        <MagicButton onClick={() => saveSettings(settings)}>{t('admin.save_coupons', 'حفظ الأكواد')}</MagicButton>
                      </div>

                      <p className="font-arabic text-white/35 text-[11px] mt-4 max-w-2xl leading-relaxed">
                        {t('admin.coupons_hint2', 'خصم ١٠٠٪ = الكتاب مجاني تماماً، بدون رسوم توصيل. خانة العدد تحدّد كم مرة يُستخدم الكود (٠ = بلا حد) — كل استخدام لكود مجاني هو كتاب حقيقي بتكلفة حقيقية.')}
                      </p>
                    </>
                  );
                })()}
              </div>
            ) : tab === 'stories' ? (
              <div>
                <h2 className="font-arabic font-bold text-xl text-white mb-6">{t('admin.stories_title')}</h2>

                {/* ── Import a finished book PDF onto a print trim ───────── */}
                <div className="mb-8 p-4 rounded-2xl bg-white/[0.04] border border-white/10">
                  <h3 className="font-arabic font-black text-white text-base mb-1 flex items-center gap-2">
                    <Upload className="w-4 h-4 text-gold-500" /> {t('admin.import_title', 'استيراد كتاب جاهز')}
                  </h3>
                  <p className="font-arabic text-white/45 text-xs mb-3">
                    {t('admin.import_help', 'ارفع ملف PDF لكتاب جاهز، واختر المقاس المطلوب — نعيد ترتيبه بحواف طباعة ٣ مم ونعطيك ملفاً جاهزاً للطباعة.')}
                  </p>

                  {/* Nothing here can check who owns a book, so say it plainly
                      instead of implying the tool vetted anything. */}
                  <p className="font-arabic text-amber-300/90 text-[11px] mb-3 px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/25">
                    ⚠️ {t('admin.import_rights', 'استخدمه فقط لكتبك أو لكتاب تملك إذناً بطباعته. حقوق النشر مسؤوليتك.')}
                  </p>

                  <div className="flex flex-wrap items-end gap-3">
                    <div>
                      <label className="block font-arabic text-white/60 text-xs mb-1">{t('admin.import_file', 'ملف الكتاب (PDF)')}</label>
                      <input
                        type="file"
                        accept="application/pdf,.pdf"
                        onChange={(e) => { setImportFile(e.target.files?.[0] || null); setImportResult(null); }}
                        className="text-xs text-white/60 file:mr-3 file:rounded-lg file:border-0 file:bg-gold-500/20 file:text-gold-300 file:px-3 file:py-1.5"
                      />
                    </div>
                    <div>
                      <label className="block font-arabic text-white/60 text-xs mb-1">{t('admin.import_trim', 'المقاس (مم)')}</label>
                      {/* dir=ltr on the whole group: a size is a left-to-right
                          pair, and on an RTL page the bidi algorithm was
                          reordering "150×220" so it read 220×150. */}
                      <div className="flex items-center gap-1" dir="ltr">
                        <input type="number" value={importTrim.w} onChange={(e) => setImportTrim({ ...importTrim, w: Number(e.target.value) })} className="magic-input !py-1.5 !px-2 text-sm w-[76px] text-center" />
                        <span className="text-white/30">×</span>
                        <input type="number" value={importTrim.h} onChange={(e) => setImportTrim({ ...importTrim, h: Number(e.target.value) })} className="magic-input !py-1.5 !px-2 text-sm w-[76px] text-center" />
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {[[150, 220], [220, 220]].map(([w, h]) => (
                        <button
                          key={`${w}x${h}`}
                          type="button"
                          onClick={() => setImportTrim({ w, h })}
                          dir="ltr"
                          className={`px-2 py-1 rounded-lg font-arabic text-[11px] border transition ${
                            importTrim.w === w && importTrim.h === h
                              ? 'bg-gold-500/20 border-gold-500/50 text-gold-300'
                              : 'bg-white/5 border-white/10 text-white/50 hover:text-white'
                          }`}
                        >
                          {w}×{h}
                        </button>
                      ))}
                    </div>
                    <button
                      onClick={handleImportBook}
                      disabled={importBusy || !importFile}
                      className="flex items-center gap-2 px-4 py-2 bg-gold-500 text-[#0a1628] rounded-xl font-arabic font-bold text-sm hover:bg-gold-400 transition disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      📐 {importBusy ? t('admin.import_working_short', 'جاري التجهيز...') : t('admin.import_go', 'جهّز للطباعة')}
                    </button>
                  </div>

                  {importResult && (
                    <div className="mt-3 p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 space-y-2">
                      <p className="font-arabic text-emerald-300 text-xs">
                        ✅ {t('admin.import_result', '{{n}} صفحة · الأصل {{sw}}×{{sh}} مم ← {{w}}×{{h}} مم (+٣ مم حواف)', {
                          n: importResult.pageCount, sw: importResult.sourceWidthMm, sh: importResult.sourceHeightMm,
                          w: importResult.widthMm, h: importResult.heightMm,
                        })}
                      </p>
                      {/* The margins move when the proportions differ — better
                          said here than discovered at the printer. */}
                      {importResult.aspectChanged && (
                        <p className="font-arabic text-amber-300/90 text-[11px]">
                          ⚠️ {t('admin.import_aspect', 'نسبة الصفحة اختلفت عن الأصل، لذا ستتغيّر الهوامش قليلاً. راجع الملف قبل الطباعة.')}
                        </p>
                      )}
                      <a
                        href={importResult.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white font-arabic text-xs transition"
                      >
                        <Download className="w-3.5 h-3.5" /> {t('admin.import_download', 'تحميل الملف الجاهز')}
                      </a>

                      {/* Send to BookPod. Needs the cover/interior split, which
                          a one-page PDF has no way to produce. */}
                      {importResult.coverPath && importResult.interiorPath && (
                        <div className="mt-3 pt-3 border-t border-white/10 space-y-2">
                          <p className="font-arabic text-white/55 text-[11px]">
                            📦 {importCover
                              ? (importDropFirst
                                  ? t('admin.import_send_title_own_drop', 'إرسال إلى BookPod للطباعة — غلافك، والداخل من الصفحة ٢ ({{n}} صفحة), استلام من المطبعة.', { n: importInterior().pages })
                                  : t('admin.import_send_title_own', 'إرسال إلى BookPod للطباعة — غلافك، والداخل كل الصفحات ({{n}}), استلام من المطبعة.', { n: importInterior().pages }))
                              : t('admin.import_send_title', 'إرسال إلى BookPod للطباعة — الغلاف الصفحة ١، والداخل {{n}} صفحة، استلام من المطبعة.', { n: importResult.interiorPages })}
                          </p>
                          {/* Spelled out because it changes what gets printed:
                              with your own cover, page 1 is a page of the book. */}
                          {importCover && (
                            <p className="font-arabic text-emerald-300/80 text-[11px]">
                              ✅ {t('admin.import_keeps_all_pages', 'لن تُحذف أي صفحة — الصفحة الأولى تبقى داخل الكتاب لأن الغلاف صار ملفاً منفصلاً.')}
                            </p>
                          )}
                          {/* Design a real cover. Page 1 of a manuscript is body
                              text, so "the cover" is a page of paragraphs. */}
                          <div className="rounded-xl border border-white/10 bg-white/5 p-2.5 space-y-2">
                            <p className="font-arabic text-white/70 text-[11px] font-bold">
                              🎨 {t('admin.import_cover_design_title', 'تصميم غلاف للكتاب')}
                            </p>
                            <p className="font-arabic text-white/45 text-[10px] leading-relaxed">
                              {t('admin.import_cover_design_desc', 'اكتب موضوع الكتاب بكلماتك، ونصمّم غلافاً كاملاً (وجه + كعب + ظهر) بمقاس الكتاب. صورة واحدة مدفوعة (~$0.04).')}
                            </p>
                            {/* The name is printed ON the cover and is what
                                BookPod files the book under. Left empty it
                                falls back to the PDF's filename, which is how
                                a book ended up called after its scan. */}
                            <div className="flex flex-wrap items-end gap-2 mb-2">
                              <div className="flex-1 min-w-[180px]">
                                <label className="block font-arabic text-white/50 text-[10px] mb-1">{t('admin.import_cover_title', 'اسم الكتاب (يُطبع على الغلاف)')}</label>
                                <input
                                  type="text"
                                  value={importTitle}
                                  onChange={(e) => setImportTitle(e.target.value)}
                                  placeholder={importFile?.name?.replace(/\.pdf$/i, '') || t('admin.import_cover_title_ph', 'اسم الكتاب')}
                                  className="magic-input !py-1.5 text-sm w-full"
                                />
                              </div>
                              <div className="flex-1 min-w-[140px]">
                                <label className="block font-arabic text-white/50 text-[10px] mb-1">{t('admin.import_cover_author', 'اسم المؤلف (اختياري)')}</label>
                                <input
                                  type="text"
                                  value={importAuthor}
                                  onChange={(e) => setImportAuthor(e.target.value)}
                                  placeholder={t('admin.import_cover_author_ph', 'يظهر تحت الاسم على الغلاف')}
                                  className="magic-input !py-1.5 text-sm w-full"
                                />
                              </div>
                            </div>

                            <div className="flex flex-wrap items-end gap-2">
                              <div className="flex-1 min-w-[180px]">
                                <label className="block font-arabic text-white/50 text-[10px] mb-1">{t('admin.import_cover_subject', 'موضوع الكتاب')}</label>
                                <input
                                  type="text"
                                  value={importSubject}
                                  onChange={(e) => setImportSubject(e.target.value)}
                                  placeholder={t('admin.import_cover_subject_ph', 'مثال: كتاب عن الفروق في التواصل بين الرجل والمرأة')}
                                  className="magic-input !py-1.5 text-sm w-full"
                                />
                              </div>
                              <button
                                onClick={handleDesignImportedCover}
                                disabled={importCoverBusy}
                                className="px-3 py-1.5 rounded-xl bg-fuchsia-500/15 text-fuchsia-200 border border-fuchsia-400/30 hover:bg-fuchsia-500/25 font-arabic text-sm font-bold disabled:opacity-50"
                              >
                                {importCoverBusy
                                  ? t('admin.import_cover_designing_btn', 'جاري التصميم…')
                                  : t('admin.import_cover_design_btn', '🎨 صمّم الغلاف')}
                              </button>
                            </div>
                            {/* Or use the cover the owner already has. For a real
                                title this is usually the only cover that may
                                legitimately go on the book. */}
                            <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-white/10">
                              <span className="font-arabic text-white/45 text-[10px]">
                                {t('admin.import_cover_or_upload', 'أو ارفع غلافك الجاهز (PDF أو صورة):')}
                              </span>
                              <input
                                type="file"
                                accept="application/pdf,image/*"
                                disabled={importCoverBusy}
                                onChange={(e) => { handleUploadOwnCover(e.target.files?.[0] || null); e.target.value = ''; }}
                                className="text-[11px] font-arabic text-white/60 file:me-2 file:px-2.5 file:py-1 file:rounded-lg file:border-0 file:bg-gold-500/20 file:text-gold-300 file:font-bold file:cursor-pointer"
                              />
                            </div>

                            {importCover && (
                              <div className="pt-1">
                                {/* The whole flat sheet, big enough to actually
                                    check. It was a 64px thumbnail, which is no
                                    way to judge a cover you are about to pay to
                                    print — the fold, the spine text and the back
                                    were all invisible. Click opens it full size. */}
                                <a href={importCover.previewUrl} target="_blank" rel="noreferrer" className="block group">
                                  <img
                                    src={importCover.previewUrl}
                                    alt=""
                                    className="w-full max-h-72 object-contain rounded-xl border border-white/15 bg-black/40 group-hover:border-gold-500/50 transition"
                                  />
                                </a>
                                {/* Which third is which. RTL books are laid out
                                    front|spine|back, so the front is on the LEFT
                                    of the flat sheet — the opposite of what most
                                    people expect. */}
                                <div className="flex mt-1 mb-2 text-center font-arabic text-[10px] text-white/45" dir="ltr">
                                  <div className="flex-1">{importCover.rtl === false ? t('admin.cover_back', 'الظهر') : t('admin.cover_front', 'الوجه')}</div>
                                  <div className="w-16 text-gold-400/70">{t('admin.cover_spine', 'الكعب')}</div>
                                  <div className="flex-1">{importCover.rtl === false ? t('admin.cover_front', 'الوجه') : t('admin.cover_back', 'الظهر')}</div>
                                </div>
                                <div className="font-arabic text-emerald-300/90 text-[10px] leading-relaxed">
                                  {importCover.source === 'upload-pdf'
                                    ? t('admin.import_cover_ready_own', 'غلافك جاهز — سيُرسل كما هو بدل الصفحة الأولى.')
                                    : importCover.source === 'upload-image'
                                      ? t('admin.import_cover_ready_own_img', 'غلافك جاهز — رُتّب كغلاف كامل بدل الصفحة الأولى.')
                                      : t('admin.import_cover_ready', 'الغلاف جاهز — سيُرسل بدل الصفحة الأولى.')}
                                  {importCover.widthMm && (
                                    <span className="block text-white/35" dir="ltr">
                                      {importCover.widthMm}×{importCover.heightMm}mm{importCover.spineMm ? ` · spine ${importCover.spineMm}mm` : ''}
                                    </span>
                                  )}
                                  {/* The book's own first page. Kept by
                                      default — a new cover wraps around the
                                      book, it does not consume a page of it.
                                      Tick only when page 1 IS the old cover. */}
                                  <label className="mt-1.5 flex items-center gap-1.5 cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={importDropFirst}
                                      onChange={(e) => setImportDropFirst(e.target.checked)}
                                      className="accent-gold-500"
                                    />
                                    <span className="font-arabic text-white/60 text-[10px]">
                                      {t('admin.import_drop_first', 'احذف الصفحة الأولى من الداخل (إذا كانت الغلاف القديم)')}
                                    </span>
                                  </label>
                                  <span className="block font-arabic text-white/35 text-[10px] mt-0.5">
                                    {importDropFirst
                                      ? t('admin.import_first_dropped', 'الداخل: من الصفحة ٢ فصاعداً')
                                      : t('admin.import_first_kept', 'الداخل: كل الصفحات — الصفحة الأولى محفوظة')}
                                  </span>
                                  <button
                                    onClick={() => setImportCover(null)}
                                    className="mt-1 block text-white/40 hover:text-white/70 underline"
                                  >
                                    {t('admin.import_cover_clear', 'تراجع — استخدم الصفحة الأولى')}
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>

                          {/* The wraparound caveat — only while page 1 is still the cover. */}
                          {!importCover && (
                            <p className="font-arabic text-amber-300/85 text-[11px]">
                              ⚠️ {t('admin.import_cover_note', 'الغلاف المرسل هو الوجه الأمامي فقط (بدون كعب أو ظهر). إن كان لديك غلاف كامل جهّزه وأرسله من BookPod مباشرة.')}
                            </p>
                          )}
                          <div className="flex flex-wrap items-end gap-2">
                            <div>
                              <label className="block font-arabic text-white/50 text-[10px] mb-1">{t('admin.import_recipient', 'اسم المستلم')}</label>
                              <input type="text" value={importSend.name} onChange={(e) => setImportSend({ ...importSend, name: e.target.value })} className="magic-input !py-1.5 text-sm max-w-[160px]" />
                            </div>
                            <div>
                              <label className="block font-arabic text-white/50 text-[10px] mb-1">{t('admin.import_phone', 'رقم الهاتف')}</label>
                              <input type="tel" value={importSend.phone} onChange={(e) => setImportSend({ ...importSend, phone: e.target.value })} className="magic-input !py-1.5 text-sm max-w-[140px]" dir="ltr" />
                            </div>
                            <div>
                              <label className="block font-arabic text-white/50 text-[10px] mb-1">{t('admin.import_qty', 'عدد النسخ')}</label>
                              <input type="number" min={1} value={importSend.qty} onChange={(e) => setImportSend({ ...importSend, qty: Math.max(1, Number(e.target.value) || 1) })} className="magic-input !py-1.5 !px-2 text-sm w-[70px] text-center" dir="ltr" />
                            </div>

                            {/* How this book is printed. The size already
                                comes from the trim chosen above; these are the
                                three BookPod also decides per book. Left on the
                                default, nothing changes. */}
                            <div>
                              <label className="block font-arabic text-white/50 text-[10px] mb-1">{t('admin.print_color_label', 'الطباعة')}</label>
                              <select
                                value={importSend.printColor}
                                onChange={(e) => setImportSend({ ...importSend, printColor: e.target.value })}
                                className="magic-input !py-1.5 !px-2 text-sm"
                              >
                                <option value="" className="bg-[#0a1628]">{t('admin.print_default_short', 'الافتراضي')}</option>
                                <option value="color" className="bg-[#0a1628]">{t('admin.print_color', 'ملوّن')}</option>
                                <option value="bw" className="bg-[#0a1628]">{t('admin.print_bw', 'أبيض وأسود')}</option>
                              </select>
                            </div>
                            <div>
                              <label className="block font-arabic text-white/50 text-[10px] mb-1">{t('admin.paper_label', 'الورق')}</label>
                              <select
                                value={importSend.sheetType}
                                onChange={(e) => setImportSend({ ...importSend, sheetType: e.target.value })}
                                className="magic-input !py-1.5 !px-2 text-sm"
                              >
                                <option value="" className="bg-[#0a1628]">{t('admin.print_default_short', 'الافتراضي')}</option>
                                <option value="chromo170" className="bg-[#0a1628]">{t('admin.paper_chromo', 'كوشيه ١٧٠ غرام')}</option>
                                <option value="white110" className="bg-[#0a1628]">{t('admin.paper_white', 'أبيض عادي ١١٠ غرام')}</option>
                              </select>
                            </div>
                            <div>
                              <label className="block font-arabic text-white/50 text-[10px] mb-1">{t('admin.lam_label', 'الغلاف')}</label>
                              <select
                                value={importSend.lamination}
                                onChange={(e) => setImportSend({ ...importSend, lamination: e.target.value })}
                                className="magic-input !py-1.5 !px-2 text-sm"
                              >
                                <option value="" className="bg-[#0a1628]">{t('admin.print_default_short', 'الافتراضي')}</option>
                                <option value="matt" className="bg-[#0a1628]">{t('admin.lam_matt', 'مطفي (مات)')}</option>
                                <option value="flat" className="bg-[#0a1628]">{t('admin.lam_flat', 'لامع (flat)')}</option>
                                <option value="none" className="bg-[#0a1628]">{t('admin.lam_none', 'بدون تغليف')}</option>
                              </select>
                            </div>
                            <button
                              onClick={handleSendImported}
                              disabled={importSending}
                              className="flex items-center gap-1.5 px-3 py-2 bg-magic-600 hover:bg-magic-500 text-white rounded-xl font-arabic font-bold text-xs transition disabled:opacity-40"
                            >
                              <Package className="w-3.5 h-3.5" />
                              {importSending ? t('admin.sending', 'جارٍ الإرسال...') : t('admin.import_send_btn', 'إرسال إلى BookPod')}
                            </button>
                            {/* Check before you print: the exact pair that the
                                send would upload, including whichever cover is
                                active. Sits BEFORE the send button in reading
                                order for the same reason. */}
                            <button
                              onClick={handleSaveImportedFiles}
                              className="flex items-center gap-1.5 px-3 py-2 bg-white/10 hover:bg-white/15 text-white/80 rounded-xl font-arabic font-bold text-xs transition"
                            >
                              <Download className="w-3.5 h-3.5" />
                              {t('admin.import_save_files', 'حفظ الملفات للمراجعة')}
                            </button>
                          </div>
                          {importJob && (
                            <p className="font-arabic text-emerald-300 text-[11px]">
                              ✅ {t('admin.import_job', 'رقم الطلب لدى BookPod: {{id}} · {{n}} نسخة', { id: importJob.jobId, n: importJob.quantity })}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* ── Wizard switches: features hidden from customers until the
                       owner turns them back on. Saved on click. Deliberately
                       gold-bordered — the earlier white/5 card was invisible
                       against the dark dashboard and got scrolled past. ── */}
                <div className="mb-8 p-4 rounded-2xl bg-gold-500/[0.07] border-2 border-gold-500/40 shadow-[0_0_20px_rgba(212,169,55,0.10)]">
                  <h3 className="font-arabic font-black text-gold-500 text-base mb-1 flex items-center gap-2">
                    <Settings className="w-4 h-4" /> {t('admin.wizard_flags_title', 'خيارات خطوات الإنشاء')}
                  </h3>
                  <p className="font-arabic text-white/45 text-xs mb-3">
                    {t('admin.wizard_flags_help', 'تحكّم بما يظهر للعميل في خطوات إنشاء القصة.')}
                  </p>
                  <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2">
                    <FlagSwitch
                      on={!!settings.allowSkipPhoto}
                      label={t('admin.flag_skip_photo', 'السماح بالطلب بدون صورة الطفل')}
                      help={t('admin.flag_skip_photo_help', 'مطفأ = صورة الطفل إجبارية في الخطوة ١')}
                      onToggle={() => saveFlag('allowSkipPhoto', !settings.allowSkipPhoto)}
                    />
                    {/* Turning this on used to guarantee a failed build: the
                        illustrator needs a reference photo, so a photo-less order
                        was paid for and then died at the first page. Checkout now
                        refuses those orders, so the flag is safe but pointless —
                        say so rather than letting it look usable. */}
                    {!!settings.allowSkipPhoto && (
                      <div className="w-full px-3 py-2 rounded-xl bg-red-500/10 border border-red-500/25 flex items-start gap-2">
                        <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                        <p className="font-arabic text-red-300 text-xs leading-relaxed">
                          {t('admin.flag_skip_photo_warn', 'الرسومات تحتاج صورة الطفل. مع تفعيل هذا الخيار سيصل العميل إلى الدفع ثم يُرفض طلبه، لأن الكتاب لا يمكن إنشاؤه بدون صورة.')}
                        </p>
                      </div>
                    )}
                    <FlagSwitch
                      on={!!settings.aiModeEnabled}
                      label={t('admin.flag_ai_mode', 'إظهار «بالذكاء الاصطناعي» في الخطوة ٢')}
                      help={t('admin.flag_ai_mode_help', 'مطفأ = العميل يرى القصص الجاهزة فقط')}
                      onToggle={() => saveFlag('aiModeEnabled', !settings.aiModeEnabled)}
                    />
                  </div>
                </div>

                {/* ── Story books group (kept separate from coloring books) ── */}
                <h3 className="font-arabic font-bold text-lg text-white mb-1">
                  📚 {t('admin.story_books_title', 'القصص')}
                  <span className="text-white/40 text-sm font-normal mr-2">({settings.themes.filter((th: any) => !th.isColoring).length})</span>
                </h3>
                <p className="font-arabic text-white/50 text-sm mb-3">{t('admin.story_books_desc', 'قصص كاملة بالنص والصور (٣٤ صفحة)')}</p>

                {/* Which stories are actually earning, and which are sitting
                    finished in a drawer.

                    Five of twenty-seven are drafts right now — including three
                    written this month — and the only way to know that was to
                    scroll the whole list reading a small toggle on each row. A
                    story that is finished but not ticked is invisible to every
                    customer, which is an expensive thing to discover by
                    accident. */}
                {(() => {
                  const storyThemes = settings.themes.filter((th: any) => !th.isColoring);
                  const readyCount = storyThemes.filter((th: any) => th.ready).length;
                  const draftCount = storyThemes.length - readyCount;
                  const chips: { id: 'all' | 'ready' | 'draft'; label: string; n: number }[] = [
                    { id: 'all', label: t('admin.story_f_all', 'الكل'), n: storyThemes.length },
                    { id: 'ready', label: t('admin.story_f_ready', 'جاهزة'), n: readyCount },
                    { id: 'draft', label: t('admin.story_f_draft', 'مسودة — مخفية عن العملاء'), n: draftCount },
                  ];
                  return (
                    <div className="mb-4 flex flex-wrap items-center gap-2">
                      {chips.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          aria-pressed={storyFilter === c.id}
                          onClick={() => setStoryFilter(c.id)}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl font-arabic text-xs font-bold border transition-all ${
                            storyFilter === c.id
                              ? 'bg-gold-500/20 border-gold-500/50 text-gold-300'
                              : 'bg-white/5 border-white/10 text-white/55 hover:border-white/25'
                          } ${c.id === 'draft' && c.n > 0 && storyFilter !== c.id ? '!border-amber-500/40 !text-amber-300' : ''}`}
                        >
                          {c.label}
                          <span className="opacity-60" dir="ltr">{c.n}</span>
                        </button>
                      ))}
                      <input
                        type="text"
                        value={storySearch}
                        onChange={(e) => setStorySearch(e.target.value)}
                        placeholder={t('admin.story_search_ph', 'ابحث عن قصة…')}
                        className="magic-input !py-1.5 text-sm flex-1 min-w-[160px] max-w-[260px]"
                      />
                    </div>
                  );
                })()}

                <div className="space-y-4">
                  {settings.themes.map((theme: any, index: number) => {
                    if (theme.isColoring) return null;
                    if (storyFilter === 'ready' && !theme.ready) return null;
                    if (storyFilter === 'draft' && theme.ready) return null;
                    const q = storySearch.trim().toLowerCase();
                    if (q && !`${theme.label || ''} ${theme.id || ''}`.toLowerCase().includes(q)) return null;
                    return (
                    <div
                      key={theme.id}
                      className={`px-3 py-2 bg-white/5 rounded-xl border flex flex-wrap items-center gap-1.5 border-e-2 ${
                        theme.ready ? 'border-white/10 border-e-transparent' : 'border-white/10 border-e-amber-500/60'
                      }`}
                    >
                      {/* Name sits inline with the actions — one compact row per story */}
                      <input
                        type="text"
                        className="magic-input flex-1 min-w-[140px] sm:max-w-[210px] !py-1.5 text-sm"
                        title={t('admin.story_name', 'اسم القصة')}
                        placeholder={t('admin.story_name', 'اسم القصة')}
                        value={theme.label || ''}
                        onChange={(e) => {
                          const newThemes = [...settings.themes];
                          newThemes[index].label = e.target.value;
                          setSettings({ ...settings, themes: newThemes });
                        }}
                      />

                      {/* The series/part chip lived here. Removed on request —
                          the owner knows the order, and it crowded the row. The
                          series fields themselves stay on the theme. */}

                      {/* Ready toggle — only `ready` themes appear in the customer wizard */}
                      <label
                        className={`flex items-center gap-1 px-2 py-1 rounded-lg font-arabic text-xs cursor-pointer transition-colors border ${
                          theme.ready
                            ? 'bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 border-emerald-500/30'
                            : 'bg-white/5 hover:bg-white/10 text-white/60 border-white/10'
                        }`}
                        title={t('admin.ready_help', 'فعّل هذا الخيار لإظهار القصة للعملاء في خطوات الإنشاء')}
                      >
                        <input
                          type="checkbox"
                          className="accent-emerald-500"
                          checked={!!theme.ready}
                          onChange={(e) => {
                            const newThemes = [...settings.themes];
                            newThemes[index].ready = e.target.checked;
                            setSettings({ ...settings, themes: newThemes });
                          }}
                        />
                        {theme.ready
                          ? t('admin.ready_short', 'جاهزة')
                          : t('admin.draft_short', 'مسودة')}
                      </label>

                      {/* Which gender the demo cover shows.
                          The wizard sorts its grid by this, so a parent who
                          says "بنت" sees the books with a girl on the cover
                          first. Left blank it stays unknown and nothing is
                          assumed — blank must never quietly mean boy. */}
                      <div className="flex items-center gap-0.5 px-1 py-0.5 rounded-lg bg-dark-800 border border-white/10" title={t('admin.demo_gender_help', 'جنس الطفل في صورة الغلاف التجريبي — يرتّب القائمة للعميل')}>
                        {([
                          { v: 'male' as const, icon: '👦' },
                          { v: 'female' as const, icon: '👧' },
                        ]).map((o) => {
                          const on = theme.demoGender === o.v;
                          return (
                            <button
                              key={o.v}
                              type="button"
                              aria-pressed={on}
                              onClick={() => {
                                const newThemes = [...settings.themes];
                                // Clicking the active one clears it back to unknown.
                                newThemes[index] = { ...newThemes[index], demoGender: on ? undefined : o.v };
                                setSettings({ ...settings, themes: newThemes });
                              }}
                              className={`px-1.5 py-0.5 rounded text-xs transition-colors ${
                                on ? 'bg-gold-500/25 ring-1 ring-gold-500/50' : 'opacity-35 hover:opacity-80'
                              }`}
                            >
                              {o.icon}
                            </button>
                          );
                        })}
                      </div>

                      {/* View the book in each language */}
                      <div className="flex items-center gap-0.5 px-1 py-0.5 rounded-lg bg-dark-800 border border-white/10">
                        <Eye className="w-3.5 h-3.5 text-gold-500 shrink-0" />
                        {/* Previewed as whatever THIS story's cover shows.
                            There used to be a second 👦/👧 switch at the top of
                            the tab for this, which meant two identical-looking
                            gender controls on one screen meaning different
                            things — and nothing stopped you previewing a boy's
                            book under a girl's name, which is the mismatch the
                            preview exists to catch. The row already says what
                            the artwork is; the preview just follows it. */}
                        {(theme.demoGender === 'female'
                          ? [
                              { lng: 'ar', label: 'ع', name: 'سارة' },
                              { lng: 'en', label: 'EN', name: 'Sara' },
                              { lng: 'he', label: 'עב', name: 'שרה' },
                            ]
                          : [
                              { lng: 'ar', label: 'ع', name: 'إياد' },
                              { lng: 'en', label: 'EN', name: 'Ahmad' },
                              { lng: 'he', label: 'עב', name: 'עדי' },
                            ]
                        ).map((o) => (
                          <Link
                            key={o.lng}
                            to={`/book/${theme.id}?name=${encodeURIComponent(o.name)}&lng=${o.lng}&gender=${theme.demoGender === 'female' ? 'female' : 'male'}`}
                            target="_blank"
                            className="px-1.5 py-0.5 rounded text-xs font-bold text-white/70 hover:text-gold-500 hover:bg-white/5 transition-colors"
                          >
                            {o.label}
                          </Link>
                        ))}
                      </div>

                      <button
                        onClick={() => openEditor(index)}
                        className="flex items-center gap-1 px-2 py-1 bg-gold-500/20 hover:bg-gold-500/30 text-gold-500 rounded-lg font-arabic text-xs transition-colors border border-gold-500/30"
                      >
                        <BookOpen className="w-3.5 h-3.5" /> {t('admin.edit_short', 'تعديل')}
                      </button>

                      {/* Build the colouring version of THIS story: same
                          sixteen scenes, drawn as line art. Nothing to write —
                          the story already says what happens on each page. */}
                      {/* Only offered once there is something to open — the
                          build button below is what creates it. */}
                      {!!theme.coloringImages?.length && (
                        <Link
                          to={`/book/${theme.id}?view=coloring`}
                          target="_blank"
                          className="flex items-center gap-1 px-2 py-1 bg-amber-500/10 hover:bg-amber-500/20 text-amber-200 rounded-lg font-arabic text-xs transition-colors border border-amber-500/20"
                        >
                          <Eye className="w-3.5 h-3.5" /> {t('admin.view_coloring_short', 'عرض التلوين')}
                        </Link>
                      )}

                      <button
                        onClick={() => handleGenerateColoringFor(theme)}
                        disabled={generatingThemeId === theme.id}
                        title={t('admin.coloring_build_help', 'يولّد كتاب التلوين من مشاهد هذه القصة نفسها')}
                        className="flex items-center gap-1 px-2 py-1 bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 rounded-lg font-arabic text-xs transition-colors border border-amber-500/30 disabled:opacity-50"
                      >
                        🖍️ {theme.coloringCover
                          ? t('admin.coloring_rebuild', 'تلوين ↻')
                          : t('admin.coloring_build', 'كتاب تلوين')}
                      </button>

                      {/* Generate AI photos */}
                      <button
                        onClick={() => handleGenerateTheme(theme.id, (theme.generatedImages?.length ?? 0) > 0)}
                        disabled={generatingThemeId === theme.id}
                        className="flex items-center gap-1 px-2 py-1 bg-purple-500/15 hover:bg-purple-500/25 text-purple-300 rounded-lg font-arabic text-xs transition-colors border border-purple-500/30 disabled:opacity-50"
                        title={t('admin.generate_ai_help', 'توليد صور الذكاء الاصطناعي لهذه القصة')}
                      >
                        {generatingThemeId === theme.id
                          ? `⏳ ${t('admin.generating_short', 'جاري...')}`
                          : (theme.generatedImages?.length ?? 0) > 0
                            ? `✅ ${t('admin.regen_short', 'الصور')}`
                            : `🎨 ${t('admin.regen_short', 'الصور')}`}
                      </button>

                      {/* Generate photoreal (face-swap) — Style B / Taletoons */}
                      <button
                        onClick={() => handleGeneratePhotoreal(theme.id)}
                        disabled={generatingThemeId === theme.id}
                        className="flex items-center gap-1 px-2 py-1 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 rounded-lg font-arabic text-xs transition-colors border border-emerald-500/30 disabled:opacity-50"
                        title={t('admin.generate_photoreal_help', 'توليد قوالب واقعية وتبديل وجه الطفل (نمط Taletoons)')}
                      >
                        📸 {t('admin.faceswap_short', 'تبديل الوجه')}
                      </button>

                      <button
                        onClick={() => deleteTheme(index)}
                        className="flex items-center gap-1 px-2 py-1 bg-red-500/10 hover:bg-red-500/20 text-red-400 rounded-lg font-arabic text-xs transition-colors border border-red-500/30"
                        title={t('admin.delete_theme', 'حذف الموضوع')}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>

                      {/* Series/part, beside delete at the end of the row. Just
                          the link glyph and the part number — the row is already
                          crowded, and the full "سلسلة البحر · الجزء ٢" is one
                          hover away. Owner-facing only; customers see a plain
                          title. */}
                      {theme.seriesPart && seriesBadge(theme, themeSerieses, 'ar') && (
                        <span
                          className="shrink-0 w-7 h-7 inline-flex items-center justify-center gap-0.5 rounded-lg bg-gold-500/15 border border-gold-500/30 text-gold-400/90 font-arabic text-[11px] leading-none cursor-help"
                          title={`${theme.seriesName || ''} · ${seriesBadge(theme, themeSerieses, 'ar')}`}
                        >
                          🔗<span className="font-bold">{theme.seriesPart}</span>
                        </span>
                      )}
                    </div>
                    );
                  })}
                  <button onClick={() => {
                     setSettings({
                       ...settings,
                       themes: [...settings.themes, { id: 'new_'+Date.now(), label: t('admin.new_story_default', 'قصة جديدة'), emoji: '✨', desc: '', ready: false }]
                     })
                  }} className="text-gold-500 font-arabic text-sm hover:underline block mb-4">{t('admin.add_new_theme')}</button>
                  <MagicButton onClick={() => saveSettings(settings)}>{t('admin.save_themes')}</MagicButton>
                </div>

                {/* Colouring books are not authored here any more. A colouring
                    order is the STORY the customer picked, drawn as line art
                    with their own child in it — zoo pages for the zoo story —
                    so there is nothing separate to write or generate. */}
              </div>
            ) : tab === 'showcase' ? (
              <div>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="font-arabic font-bold text-white text-lg">
                    📚 {t('admin.tab_showcase', 'الكتب الجاهزة')}
                    {/* Total, and how many the current filter is showing. */}
                    <span className="text-white/40 text-sm font-normal mr-2">
                      ({allBooks.length}{bookFilter || bookSearch.trim() ? ` · ${shownBooks.length}` : ''})
                    </span>
                  </h3>
                  <MagicButton onClick={fetchAllStories} size="sm" variant="outline">{t('admin.refresh_data')}</MagicButton>
                </div>
                <p className="font-arabic text-white/50 text-sm mb-3">
                  {t('admin.showcase_desc_v2', 'كل الكتب التي أنشأتها — اعرض الكتاب أو جهّز ملف الطباعة.')}
                </p>

                <div className="relative mb-4">
                  <Search className="w-4 h-4 text-white/30 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
                  <input
                    type="search"
                    value={bookSearch}
                    onChange={(e) => setBookSearch(e.target.value)}
                    placeholder={t('admin.book_search_ph', 'ابحث باسم الطفل أو الموضوع…')}
                    className="magic-input !py-2 text-sm ps-9"
                  />
                </div>

                {/* ── Print readiness. Before paying for a print run, the one
                       question that matters is which books actually have every
                       image. The theme record cannot answer it: the seed writes
                       the expected paths, so a book reads as complete before
                       anything is generated. This asks storage. ── */}
                <div className="mb-6 p-4 rounded-2xl bg-emerald-500/[0.07] border-2 border-emerald-400/30">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                    <h3 className="font-arabic font-black text-emerald-300 text-base flex items-center gap-2">
                      <Package className="w-4 h-4" /> {t('admin.readiness_title', 'جاهزية الكتب للطباعة')}
                      {readiness && (
                        <span className="font-arabic text-white/70 text-sm font-normal">
                          — {t('admin.readiness_count', '{{ready}} من {{total}} جاهز', { ready: readiness.readyCount, total: readiness.total })}
                        </span>
                      )}
                    </h3>
                    <button
                      onClick={loadReadiness}
                      disabled={readinessBusy}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/15 text-emerald-200 border border-emerald-400/30 hover:bg-emerald-500/25 font-arabic text-sm font-bold disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${readinessBusy ? 'animate-spin' : ''}`} />
                      {readinessBusy ? t('admin.readiness_checking_btn', 'جاري الفحص…') : t('admin.readiness_check', 'افحص الآن')}
                    </button>
                  </div>
                  <p className="font-arabic text-white/45 text-[11px] leading-relaxed mb-2">
                    {t('admin.readiness_desc', 'يفحص الصور الموجودة فعلاً في المخزن (١٣ صفحة + غلاف + صورة ختامية) — لا الأسماء المسجلة في القصة.')}
                  </p>

                  {!readiness ? (
                    <p className="font-arabic text-white/35 text-xs">{t('admin.readiness_idle', 'اضغط «افحص الآن» لعرض القائمة.')}</p>
                  ) : (
                    <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                      {readiness.books.map((b: any) => (
                        <div
                          key={b.id}
                          className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-arabic flex items-center gap-2 ${
                            b.ready
                              ? 'bg-emerald-500/10 border-emerald-400/25 text-emerald-100'
                              : 'bg-amber-500/10 border-amber-400/30 text-amber-100'
                          }`}
                        >
                          {b.ready ? <CheckCircle className="w-3.5 h-3.5 shrink-0 text-emerald-400" /> : <AlertCircle className="w-3.5 h-3.5 shrink-0 text-amber-400" />}
                          <span className="flex-1 truncate">{b.label || b.id}</span>
                          {b.ready ? (
                            // Ready means the files exist — this is the only
                            // place that can act on that without hunting for
                            // the book in the viewer first.
                            <button
                              onClick={() => {
                                setSendBook({ id: b.id, label: b.label });
                                setSendForm({ childName: '', fullName: '', phone: '', printColor: '', sheetType: '', lamination: '' });
                              }}
                              className="shrink-0 px-2 py-0.5 rounded-lg bg-emerald-500/25 text-emerald-100 border border-emerald-400/40 hover:bg-emerald-500/40 font-bold"
                            >
                              📤 {t('admin.readiness_send', 'أرسل')}
                            </button>
                          ) : (
                            // The gaps by number — "11 of 13" does not say which
                            // page to regenerate.
                            <span className="text-amber-300/80 shrink-0 max-w-[55%] truncate" title={b.missing.join(' · ')}>
                              {b.missing.join(' · ')}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Deliberately a second step: a print run costs money, so the
                      book, the name printed inside it and who collects it are
                      all confirmed before anything is sent. */}
                  {/* Choose who gets the book. Sits above the print panel
                      because it is the cheaper, more common action: no paper,
                      no courier, nothing to undo at a printer. */}
                  {giftBook && (
                    <div className="mt-3 p-3 rounded-2xl bg-emerald-500/10 border border-emerald-400/30">
                      <div className="flex items-center justify-between mb-2">
                        <p className="font-arabic text-emerald-100 text-xs font-bold">
                          🎁 {t('admin.gift_panel_title', 'إرسال «{{book}}» لحساب عميل', { book: giftBook.themeLabel || giftBook.childName })}
                        </p>
                        <button onClick={() => setGiftBook(null)} className="text-white/40 hover:text-white/80 text-xs font-arabic">
                          {t('common.cancel', 'إلغاء')}
                        </button>
                      </div>
                      <div className="grid gap-1.5 sm:grid-cols-2 mb-2">
                        <select
                          value={giftUserId}
                          onChange={(e) => setGiftUserId(e.target.value)}
                          className="px-2.5 py-1.5 rounded-xl bg-white/10 border border-white/15 text-white text-[11px] font-arabic"
                        >
                          <option value="">{t('admin.gift_pick', 'اختر العميل…')}</option>
                          {(customers?.customers || []).map((c: any) => (
                            <option key={c._id || c.id} value={c._id || c.id} className="bg-[#0a1628]">
                              {c.name} — {c.email}
                            </option>
                          ))}
                        </select>
                        <input
                          value={giftNote}
                          onChange={(e) => setGiftNote(e.target.value)}
                          placeholder={t('admin.gift_note', 'رسالة بتوصله مع الكتاب (اختياري)')}
                          className="px-2.5 py-1.5 rounded-xl bg-white/10 border border-white/15 text-white text-[11px] font-arabic placeholder:text-white/30"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={sendGift}
                        disabled={!giftUserId || giftBusy}
                        className="w-full px-3 py-2 rounded-xl bg-emerald-500 text-[#0a1628] font-arabic font-bold text-xs disabled:opacity-40"
                      >
                        {giftBusy ? t('admin.gift_sending', 'جاري الإرسال...') : t('admin.gift_send', 'أرسل الكتاب لحسابه')}
                      </button>
                      <p className="font-arabic text-white/40 text-[10px] mt-1.5">
                        {t('admin.gift_hint2', 'الكتاب بيظهر بحسابه ويقدر يقرأه — بدون طلب وبدون دفع. وبتوصله رسالة بالمحادثة كمان.')}
                      </p>
                    </div>
                  )}

                  {sendBook && (
                    <div className="mt-3 p-3 rounded-2xl bg-emerald-500/10 border border-emerald-400/30">
                      <div className="flex items-center justify-between mb-2">
                        <p className="font-arabic text-emerald-100 text-xs font-bold">
                          📤 {t('admin.send_panel_title', 'إرسال «{{book}}» للطباعة', { book: sendBook.label || sendBook.id })}
                        </p>
                        <button onClick={() => setSendBook(null)} className="text-white/40 hover:text-white/80 text-xs font-arabic">
                          {t('common.cancel', 'إلغاء')}
                        </button>
                      </div>
                      <div className="grid gap-1.5 sm:grid-cols-3 mb-2">
                        <input
                          value={sendForm.childName}
                          onChange={(e) => setSendForm({ ...sendForm, childName: e.target.value })}
                          placeholder={t('admin.send_child_name', 'اسم الطفل داخل الكتاب')}
                          className="px-2.5 py-1.5 rounded-xl bg-white/10 border border-white/15 text-white text-[11px] font-arabic placeholder:text-white/30"
                        />
                        <input
                          value={sendForm.fullName}
                          onChange={(e) => setSendForm({ ...sendForm, fullName: e.target.value })}
                          placeholder={t('admin.send_receiver', 'اسم المستلم')}
                          className="px-2.5 py-1.5 rounded-xl bg-white/10 border border-white/15 text-white text-[11px] font-arabic placeholder:text-white/30"
                        />
                        <input
                          value={sendForm.phone}
                          onChange={(e) => setSendForm({ ...sendForm, phone: e.target.value })}
                          placeholder={t('admin.send_phone', 'رقم الهاتف')}
                          dir="ltr"
                          className="px-2.5 py-1.5 rounded-xl bg-white/10 border border-white/15 text-white text-[11px] font-arabic placeholder:text-white/30"
                        />
                      </div>

                      {/* How this copy is printed. Left on «حسب نوع الكتاب» it
                          behaves exactly as every job so far: a story in colour
                          on coated stock, a colouring book black-and-white on
                          plain paper. */}
                      <div className="grid gap-1.5 sm:grid-cols-3 mb-2">
                        <select
                          value={sendForm.printColor}
                          onChange={(e) => setSendForm({ ...sendForm, printColor: e.target.value })}
                          className="px-2.5 py-1.5 rounded-xl bg-white/10 border border-white/15 text-white text-[11px] font-arabic"
                        >
                          <option value="" className="bg-[#0a1628]">{t('admin.print_color_default', 'الطباعة: حسب نوع الكتاب')}</option>
                          <option value="color" className="bg-[#0a1628]">{t('admin.print_color', 'ملوّن')}</option>
                          <option value="bw" className="bg-[#0a1628]">{t('admin.print_bw', 'أبيض وأسود')}</option>
                        </select>
                        <select
                          value={sendForm.sheetType}
                          onChange={(e) => setSendForm({ ...sendForm, sheetType: e.target.value })}
                          className="px-2.5 py-1.5 rounded-xl bg-white/10 border border-white/15 text-white text-[11px] font-arabic"
                        >
                          <option value="" className="bg-[#0a1628]">{t('admin.paper_default', 'الورق: حسب نوع الكتاب')}</option>
                          <option value="chromo170" className="bg-[#0a1628]">{t('admin.paper_chromo', 'كوشيه ١٧٠ غرام')}</option>
                          <option value="white110" className="bg-[#0a1628]">{t('admin.paper_white', 'أبيض عادي ١١٠ غرام')}</option>
                        </select>
                        <select
                          value={sendForm.lamination}
                          onChange={(e) => setSendForm({ ...sendForm, lamination: e.target.value })}
                          className="px-2.5 py-1.5 rounded-xl bg-white/10 border border-white/15 text-white text-[11px] font-arabic"
                        >
                          <option value="" className="bg-[#0a1628]">{t('admin.lam_default', 'الغلاف: الافتراضي')}</option>
                          <option value="matt" className="bg-[#0a1628]">{t('admin.lam_matt', 'مطفي (مات)')}</option>
                          <option value="flat" className="bg-[#0a1628]">{t('admin.lam_flat', 'لامع (flat)')}</option>
                          <option value="none" className="bg-[#0a1628]">{t('admin.lam_none', 'بدون تغليف')}</option>
                        </select>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-arabic text-amber-200/70 text-[10px]">
                          ⚠️ {t('admin.send_cost_note', 'طباعة حقيقية ومدفوعة — نسخة واحدة، استلام من المطبعة في القدس.')}
                        </p>
                        <button
                          onClick={submitReadyBook}
                          disabled={sendBusy}
                          className="shrink-0 px-3 py-1.5 rounded-xl bg-emerald-500/30 text-emerald-50 border border-emerald-400/50 hover:bg-emerald-500/45 font-arabic text-[11px] font-bold disabled:opacity-50"
                        >
                          {sendBusy ? t('admin.import_sending', 'جاري الإرسال إلى BookPod...') : t('admin.send_now', 'إرسال إلى BookPod')}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* What was actually SENT. Customer orders carry their BookPod
                      job on the order card; demo books and imported PDFs kept
                      nothing, so a print run left no trace anywhere. */}
                  {printJobs && printJobs.length > 0 && (
                    <div className="mt-4 pt-3 border-t border-white/10">
                      {(() => {
                        const cancelled = printJobs.filter((j: any) => j.bookpodStatus === 'CANCELLED').length;
                        const shown = printJobs.filter((j: any) => !(hideCancelledJobs && j.bookpodStatus === 'CANCELLED'));
                        return (
                          <div className="flex flex-wrap items-center gap-2 mb-1.5">
                            <p className="font-arabic text-white/70 text-[11px] font-bold">
                              📦 {t('admin.sent_log_title', 'آخر ما أُرسل للطباعة')}
                              <span className="text-white/35"> — {shown.length}</span>
                            </p>
                            {cancelled > 0 && (
                              <button
                                type="button"
                                onClick={() => setHideCancelledJobs((v) => !v)}
                                className="px-2 py-0.5 rounded-lg border border-white/15 text-white/60 hover:text-white hover:border-white/30 text-[10px] font-arabic transition-colors"
                              >
                                {hideCancelledJobs
                                  ? t('admin.sent_show_cancelled', 'أظهر الملغاة ({{n}})', { n: cancelled })
                                  : t('admin.sent_hide_cancelled', 'أخفِ الملغاة ({{n}})', { n: cancelled })}
                              </button>
                            )}
                            {shown.length > 8 && (
                              <button
                                type="button"
                                onClick={() => setShowAllJobs((v) => !v)}
                                className="px-2 py-0.5 rounded-lg border border-white/15 text-white/60 hover:text-white hover:border-white/30 text-[10px] font-arabic transition-colors"
                              >
                                {showAllJobs
                                  ? t('admin.sent_show_less', 'اعرض أقل')
                                  : t('admin.sent_show_all', 'اعرض الكل ({{n}})', { n: shown.length })}
                              </button>
                            )}
                          </div>
                        );
                      })()}
                      {/* Paying one print run. Only ever opened from a job
                          that BookPod has not been paid for. */}
                      {payJob && (
                        <div className="mb-3 p-3 rounded-2xl bg-emerald-500/10 border border-emerald-400/30">
                          <div className="flex items-center justify-between mb-2">
                            <p className="font-arabic text-emerald-100 text-xs font-bold">
                              💳 {t('admin.pay_title', 'دفع طلب الطباعة #{{n}}', { n: payJob.bookpodJobId })}
                            </p>
                            <button onClick={() => { setPayJob(null); setPayStuck(null); }} className="text-white/40 hover:text-white/80 text-xs font-arabic">
                              {t('common.cancel', 'إلغاء')}
                            </button>
                          </div>

                          {payStuck ? (
                            /* Money may already have moved. No retry button —
                               a second card here can charge the first twice. */
                            <div className="p-2.5 rounded-xl bg-red-500/15 border border-red-400/40">
                              <p className="font-arabic text-red-200 text-[11px] font-bold mb-1">
                                ⚠️ {t('admin.pay_reconcile_title', 'وقف — لا تحاول مرة ثانية')}
                              </p>
                              <p className="font-arabic text-red-100/80 text-[11px] leading-relaxed">{payStuck}</p>
                              <p className="font-arabic text-white/50 text-[10px] mt-1.5">
                                {t('admin.pay_reconcile_help', 'تواصل مع BookPod ومعك رقم الطلب. محاولة ثانية ممكن تسحب من البطاقة مرتين.')}
                              </p>
                            </div>
                          ) : (
                            <>
                              <div className="grid gap-1.5 sm:grid-cols-4 mb-2" dir="ltr">
                                <input
                                  value={payCard.cardNumber}
                                  onChange={(e) => setPayCard({ ...payCard, cardNumber: e.target.value })}
                                  placeholder="Card number"
                                  inputMode="numeric"
                                  autoComplete="off"
                                  className="sm:col-span-2 px-2.5 py-1.5 rounded-xl bg-white/10 border border-white/15 text-white text-[11px] placeholder:text-white/30"
                                />
                                <input
                                  value={payCard.expiryMonth}
                                  onChange={(e) => setPayCard({ ...payCard, expiryMonth: e.target.value })}
                                  placeholder="MM"
                                  inputMode="numeric"
                                  autoComplete="off"
                                  className="px-2.5 py-1.5 rounded-xl bg-white/10 border border-white/15 text-white text-[11px] placeholder:text-white/30"
                                />
                                <input
                                  value={payCard.expiryYear}
                                  onChange={(e) => setPayCard({ ...payCard, expiryYear: e.target.value })}
                                  placeholder="YYYY"
                                  inputMode="numeric"
                                  autoComplete="off"
                                  className="px-2.5 py-1.5 rounded-xl bg-white/10 border border-white/15 text-white text-[11px] placeholder:text-white/30"
                                />
                                <input
                                  value={payCard.cvv}
                                  onChange={(e) => setPayCard({ ...payCard, cvv: e.target.value })}
                                  placeholder="CVV"
                                  inputMode="numeric"
                                  autoComplete="off"
                                  className="px-2.5 py-1.5 rounded-xl bg-white/10 border border-white/15 text-white text-[11px] placeholder:text-white/30"
                                />
                                <input
                                  value={payCard.citizenId}
                                  onChange={(e) => setPayCard({ ...payCard, citizenId: e.target.value })}
                                  placeholder="ת.ז (optional)"
                                  inputMode="numeric"
                                  autoComplete="off"
                                  className="sm:col-span-3 px-2.5 py-1.5 rounded-xl bg-white/10 border border-white/15 text-white text-[11px] placeholder:text-white/30"
                                />
                              </div>
                              <button
                                type="button"
                                onClick={submitPayment}
                                disabled={payBusy || !payCard.cardNumber || !payCard.expiryMonth || !payCard.expiryYear || !payCard.cvv}
                                className="w-full px-3 py-2 rounded-xl bg-emerald-500 text-[#0a1628] font-arabic font-bold text-xs disabled:opacity-40"
                              >
                                {payBusy ? t('admin.pay_working', 'جاري الدفع…') : t('admin.pay_now', 'ادفع المبلغ المسجّل عند BookPod')}
                              </button>
                              <p className="font-arabic text-white/40 text-[10px] mt-1.5 leading-relaxed">
                                {t('admin.pay_note', 'المبلغ هو المسجّل عند BookPod لهذا الطلب — ما بنرسل مبلغ. بيانات البطاقة ما بتتخزّن عندنا، بس رقم الفاتورة.')}
                              </p>
                            </>
                          )}
                        </div>
                      )}

                      {/* A summary first, then one card per send. The flat
                          text rows made a cancelled test look identical to the
                          one job that actually reached the printer. */}
                      {(() => {
                        const shown = printJobs.filter((j: any) => !(hideCancelledJobs && j.bookpodStatus === 'CANCELLED'));
                        const list = showAllJobs ? shown : shown.slice(0, 8);
                        const n = (f: (j: any) => boolean) => printJobs.filter(f).length;
                        return (
                          <>
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-3" dir="rtl">
                              {[
                                { v: printJobs.length, l: t('admin.jobs_stat_total', 'إرسالية'), tone: 'text-white' },
                                { v: n((j) => j.bookpodStatus === 'READY_FOR_DELIVERY'), l: t('admin.jobs_stat_ready', 'جاهز للتسليم'), tone: 'text-emerald-300' },
                                { v: n((j) => !!j.bookpodJobId && !j.paymentReference && j.bookpodStatus !== 'PAID' && j.bookpodStatus !== 'CANCELLED'), l: t('admin.jobs_stat_unpaid', 'بانتظار الدفع'), tone: 'text-amber-300' },
                                { v: n((j) => j.bookpodStatus === 'CANCELLED'), l: t('admin.jobs_stat_cancelled', 'ملغاة'), tone: 'text-white/40' },
                              ].map((x, i) => (
                                <div key={i} className="rounded-xl bg-white/5 border border-white/10 px-3 py-2 text-center">
                                  <div className={`font-arabic font-black text-lg ${x.tone}`} dir="ltr">{x.v}</div>
                                  <div className="font-arabic text-white/40 text-[10px]">{x.l}</div>
                                </div>
                              ))}
                            </div>

                            <div className="space-y-1.5">
                              {list.map((j: any) => {
                                const cancelled = j.bookpodStatus === 'CANCELLED';
                                const ready = j.bookpodStatus === 'READY_FOR_DELIVERY';
                                const payable = j.bookpodJobId && !j.paymentReference && j.bookpodStatus !== 'PAID' && !cancelled;
                                return (
                                  <div
                                    key={j._id}
                                    className={`relative overflow-hidden rounded-xl border ps-3 pe-2.5 py-2 ${
                                      j.failed ? 'bg-red-500/[0.07] border-red-500/35'
                                      : cancelled ? 'bg-white/[0.03] border-white/10 opacity-60'
                                      : ready ? 'bg-emerald-500/[0.06] border-emerald-500/25'
                                      : 'bg-white/5 border-white/12'}`}
                                  >
                                    {/* a colour rail, so the state reads before any text does */}
                                    <span className={`absolute inset-y-0 end-0 w-1 ${
                                      j.failed ? 'bg-red-400' : cancelled ? 'bg-white/15' : ready ? 'bg-emerald-400' : 'bg-amber-400/70'}`} />

                                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                      <span className="font-arabic text-white/90 text-xs font-bold truncate max-w-[55%]">{j.title}</span>
                                      {j.bookpodJobId && (
                                        <span className="px-1.5 py-0.5 rounded bg-magic-500/20 text-magic-200 text-[10px]" dir="ltr">#{j.bookpodJobId}</span>
                                      )}
                                      {j.quantity > 1 && <span className="font-arabic text-white/40 text-[10px]">× {j.quantity}</span>}
                                      <span className="font-arabic text-white/30 text-[10px] ms-auto" dir="ltr">
                                        {new Date(j.sentAt || j.createdAt).toLocaleDateString()}
                                      </span>
                                    </div>

                                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1">
                                      {j.failed && (
                                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-500/20 text-red-300 font-arabic" title={j.error || ''}>
                                          {t('admin.sent_failed', 'لم يصل — فشل الإرسال')}
                                        </span>
                                      )}
                                      {j.bookpodStatus && (
                                        <span
                                          className={`text-[10px] px-1.5 py-0.5 rounded font-arabic ${
                                            cancelled ? 'bg-red-500/15 text-red-300/80'
                                            : ready ? 'bg-emerald-500/15 text-emerald-300/80'
                                            : 'bg-amber-500/15 text-amber-200/80'}`}
                                          dir="ltr"
                                          title={cancelled ? t('admin.cancelled_hint', 'طلب ملغى عند BookPod — لا يقبل الدفع. أعد إرساله لتحصل على رقم طلب جديد.') : ''}
                                        >
                                          {String(j.bookpodStatus).replace(/_/g, ' ').toLowerCase()}
                                        </span>
                                      )}
                                      {j.paymentReference && (
                                        <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-200 text-[10px]" dir="ltr" title={t('admin.pay_ref', 'رقم الفاتورة')}>
                                          ✓ {j.paymentReference}
                                        </span>
                                      )}
                                      {j.coverSource && (
                                        <span className="font-arabic text-white/35 text-[10px]">
                                          {j.coverSource === 'page-1'
                                            ? t('admin.sent_cover_page1', 'الغلاف: الصفحة ١')
                                            : t('admin.sent_cover_own', 'الغلاف: ملف منفصل')}
                                        </span>
                                      )}
                                      {payable && (
                                        <button
                                          type="button"
                                          onClick={() => { setPayJob(j); setPayStuck(null); }}
                                          className="ms-auto px-2 py-0.5 rounded-lg bg-emerald-500/20 text-emerald-200 border border-emerald-400/30 hover:bg-emerald-500/30 text-[10px] font-arabic font-bold"
                                        >
                                          💳 {t('admin.pay_btn', 'ادفع')}
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </>
                        );
                      })()}
                    </div>
                  )}
                </div>

                {/* What the public actually sees right now, so the owner does not
                    have to read every card's toggles to find out. Each panel is
                    also a filter: click it to narrow the grid to just that
                    surface, click again to go back to everything. */}
                {/* Books held back for consent, said out loud.
                    Their toggles read "off" like any unfeatured book, so the
                    reason they are off the site does not show anywhere — and
                    the whole point is that this one is not the owner's call
                    alone. */}
                {(() => {
                  const waiting = allBooks.filter((b: any) => b.needsPermission && !b.showcase && !b.showcaseStories);
                  if (waiting.length === 0) return null;
                  return (
                    <div className="mb-4 p-3 rounded-2xl bg-amber-500/[0.07] border border-amber-500/30">
                      <p className="font-arabic font-black text-amber-300 text-sm mb-1">
                        🔒 {t('admin.needs_consent_title', '{{n}} كتاب بانتظار إذن العائلة', { n: waiting.length })}
                      </p>
                      <p className="font-arabic text-white/55 text-[11px] leading-relaxed">
                        {t('admin.needs_consent_desc', 'مرسومة من صورة طفل حقيقي، فهي مخفية عن الموقع كله حتى توافق عائلته. أزرار الإظهار تعمل — لكن القرار ليس تقنياً.')}
                      </p>
                      <p className="font-arabic text-amber-200/70 text-[11px] mt-1.5">
                        {waiting.map((b: any) => `${b.childName} — ${b.themeLabel}`).join(' · ')}
                      </p>
                    </div>
                  );
                })()}

                {/* What each public page looks like right now — as the covers,
                    not as a list of names.

                    This was a run-on line of "بهاء — مغامرة حديقة الحيوان · …",
                    nineteen of them on the stories panel, which is unreadable
                    and the wrong medium: the owner is deciding what the SHOP
                    looks like, and the answer is pictures.

                    The home strip is also honest about the slice. The page
                    shows HOME_CARD_LIMIT cards in homeTagRank order, so ticking
                    ten put four on the site and quietly dropped six while this
                    panel said "10". The ones that make it are shown bright; the
                    rest are dimmed and counted. */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
                  {([
                    { id: 'home' as const, icon: '🏠', title: t('admin.live_home', 'على الصفحة الرئيسية'),
                      books: allBooks
                        .filter((b: any) => b.showcase)
                        .sort((a: any, b: any) => homeTagRank(a.homeTag) - homeTagRank(b.homeTag)),
                      limit: HOME_CARD_LIMIT,
                      empty: t('admin.live_home_empty', 'لا شيء مختار — تظهر البطاقات الافتراضية') },
                    { id: 'stories' as const, icon: '📚', title: t('admin.live_stories', 'على صفحة القصص'),
                      books: allBooks.filter((b: any) => b.showcaseStories),
                      limit: Infinity,
                      empty: t('admin.live_stories_empty', 'لا شيء — الصفحة فارغة') },
                  ]).map((g) => {
                    const active = bookFilter === g.id;
                    const live = g.books.slice(0, g.limit === Infinity ? g.books.length : g.limit);
                    const overflow = g.books.length - live.length;
                    return (
                      <button
                        key={g.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setBookFilter(active ? null : g.id)}
                        title={t('admin.filter_hint', 'اضغط لعرض هذه الكتب فقط')}
                        className={`text-start rounded-xl border p-3 transition-colors ${
                          active
                            ? 'border-gold-500/60 bg-gold-500/10'
                            : 'border-white/10 bg-white/5 hover:border-white/25'
                        }`}
                      >
                        <div className="flex items-center justify-between mb-2">
                          <span className="font-arabic font-bold text-white/80 text-xs">{g.icon} {g.title}</span>
                          <span className={`font-arabic text-[11px] px-2 py-0.5 rounded-full border ${
                            live.length
                              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                              : 'bg-white/5 border-white/10 text-white/40'
                          }`}>
                            {overflow > 0
                              ? t('admin.live_count_capped', '{{live}} من {{total}}', { live: live.length, total: g.books.length })
                              : g.books.length}
                          </span>
                        </div>

                        {g.books.length === 0 ? (
                          <p className="font-arabic text-white/35 text-[11px]">{g.empty}</p>
                        ) : (
                          <>
                            <div className="flex items-center gap-1 flex-wrap">
                              {g.books.slice(0, 12).map((b: any, i: number) => {
                                const shown = i < live.length;
                                return (
                                  <span
                                    key={b.key}
                                    title={`${b.childName} — ${b.themeLabel}${shown ? '' : ` · ${t('admin.live_not_shown', 'لا يظهر على الصفحة')}`}`}
                                    className={`relative block w-9 h-12 rounded-md overflow-hidden border ${
                                      shown ? 'border-gold-500/40' : 'border-white/10 opacity-30 grayscale'
                                    }`}
                                  >
                                    {b.cover ? (
                                      <img src={toCardUrl(b.cover, 320)} alt="" loading="lazy"
                                           className="w-full h-full object-cover" />
                                    ) : (
                                      <span className="flex items-center justify-center w-full h-full bg-dark-700 text-xs">{b.emoji || '📘'}</span>
                                    )}
                                  </span>
                                );
                              })}
                              {g.books.length > 12 && (
                                <span className="font-arabic text-white/40 text-[11px] px-1">+{g.books.length - 12}</span>
                              )}
                            </div>
                            {overflow > 0 && (
                              <p className="font-arabic text-amber-200/70 text-[10px] mt-1.5 leading-relaxed">
                                {t('admin.live_home_capped', 'الصفحة الرئيسية تعرض {{n}} فقط — الباهتة لا تظهر. رتّبها بالوسوم.', { n: g.limit })}
                              </p>
                            )}
                          </>
                        )}
                      </button>
                    );
                  })}
                </div>

                {bookFilter && (
                  <button
                    type="button"
                    onClick={() => setBookFilter(null)}
                    className="mb-4 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/5 border border-white/15 text-white/70 hover:border-white/35 font-arabic text-[11px] transition-colors"
                  >
                    ✕ {t('admin.filter_clear', 'عرض كل الكتب')} ({allBooks.length})
                  </button>
                )}

                {storiesLoading ? (
                  <p className="font-arabic text-white/40 text-sm py-6 text-center">{t('admin.loading')}</p>
                ) : allBooks.length === 0 ? (
                  <p className="font-arabic text-white/40 text-sm py-6 text-center bg-white/5 rounded-xl border border-dashed border-white/10">
                    {t('admin.showcase_no_generated', 'لا توجد كتب مُنشأة بعد — أنشئ قصة وستظهر هنا.')}
                  </p>
                ) : shownBooks.length === 0 ? (
                  <p className="font-arabic text-white/40 text-sm py-6 text-center bg-white/5 rounded-xl border border-dashed border-white/10">
                    {bookFilter === 'home'
                      ? t('admin.filter_none_home', 'لا يوجد كتاب على الصفحة الرئيسية بعد — اضغط 🏠 على أي كتاب لإضافته.')
                      : t('admin.filter_none_stories', 'لا يوجد كتاب على صفحة القصص بعد — اضغط 📚 على أي كتاب لإضافته.')}
                  </p>
                ) : (
                  <div className="space-y-6">
                  <BatchPrintPanel
                    t={t}
                    rows={bookBatchIds.map((id) => {
                      const b = allBooks.find((x: any) => x.printKey === id);
                      return {
                        id,
                        title: localizeName(b?.childName || '—', i18n.language),
                        subtitle: b?.themeLabel,
                        detail: printReady[id]
                          ? t('admin.batch_row_ready', '✅ ملف الطباعة جاهز')
                          : t('admin.batch_row_unready', '⚠️ يحتاج تجهيز ملف الطباعة'),
                        blocked: !printReady[id],
                        isColoring: !!b?.isColoring,
                        ...(printReady[id] ? {
                          coverUrl: objectPathToUrl(`magic-fanoose/print/${id}-cover.pdf`),
                          interiorUrl: objectPathToUrl(`magic-fanoose/print/${id}-interior.pdf`),
                        } : {}),
                      };
                    })}
                    open={bookBatchOpen}
                    setOpen={setBookBatchOpen}
                    form={bookBatchForm}
                    setForm={setBookBatchForm}
                    busy={bookBatchBusy}
                    onSubmit={submitBookBatch}
                    onClear={() => setBookBatchIds([])}
                    onRemove={toggleBookBatch}
                    onPrepare={() => prepareBatchFiles()}
                    onPrepareOne={prepareOneBookFile}
                    preparing={preparing}
                    prepareDisabledReason={canBuildPrint && !canBuildPrint.ok
                      ? (t('admin.batch_prepare_blocked', 'الخادم الحالي ({{limit}}MB) لا تكفيه ذاكرته لبناء ملف طباعة — يحتاج ~{{need}}MB. جهّزها من الجهاز أو ارفع حجم الخادم.', { limit: canBuildPrint.limitMb ?? '؟', need: canBuildPrint.needMb ?? 900 }) as string)
                      : undefined}
                  />
                  {bookGroups.map((g) => (
                  <div key={g.id}>
                  <h4 className="font-arabic font-bold text-white/70 text-sm mb-2 flex items-center gap-2">
                    {g.id === 'customers' ? '🧾' : '⭐'} {g.label}
                    <span className="text-white/35 font-normal">({g.books.length})</span>
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {g.books.map((b: any) => (
                      <div key={b.key} className="bg-dark-700/50 rounded-2xl border border-white/5 p-3 flex flex-col gap-2.5 hover:border-gold-500/30 transition-all">
                        <div className="flex items-center gap-2.5 min-w-0">
                          {/* Only a book whose print PDFs already exist can join
                              a batch — the batch sends files, it never builds
                              them (this box cannot finish a build). */}
                          {b.printKey && !b.coverOnly && !b.grantedCopy && (
                            <input
                              type="checkbox"
                              checked={bookBatchIds.includes(b.printKey)}
                              onChange={() => toggleBookBatch(b.printKey)}
                              title={(printReady[b.printKey]
                                ? t('admin.batch_pick', 'أضِف هذا الكتاب إلى طلب طباعة واحد')
                                : t('admin.batch_pick_unready', 'اختره — لكن ملف طباعته يحتاج تجهيزاً قبل الإرسال')) as string}
                              className="w-4 h-4 accent-gold-500 cursor-pointer shrink-0"
                            />
                          )}
                          {(b.thumb || b.cover) ? (
                            <img
                              src={objectPathToUrl(b.thumb || b.cover)}
                              alt=""
                              loading="lazy"
                              className="w-12 h-12 rounded-lg object-cover border border-white/10 shrink-0"
                              onError={(e) => { (e.currentTarget as HTMLImageElement).style.visibility = 'hidden'; }}
                            />
                          ) : (
                            <span className="w-12 h-12 rounded-lg bg-white/5 border border-white/10 flex items-center justify-center text-xl shrink-0">{b.emoji || '📖'}</span>
                          )}
                          <div className="min-w-0">
                            <h4 className="font-arabic font-bold text-white text-sm truncate">{localizeName(b.childName || '—', i18n.language)}</h4>
                            <p className="font-arabic text-gold-500 text-xs truncate">{b.themeLabel}</p>
                            <p className="font-arabic text-white/35 text-[11px]">
                              {b.isDemo ? t('admin.book_demo', 'كتاب عرض') : t('admin.book_customer', 'كتاب عميل')}
                              {b.date ? ` · ${b.date}` : ''}{b.mode === 'ai' ? ' · AI' : ''}
                            </p>
                            {b.grantedCopy && (
                              <span
                                title={t('admin.granted_copy_help', 'نسخة وضعتها بحساب زبون — هي نفس الكتاب الأصلي، فلا تُختار للطباعة مرة ثانية، ولا تُحذف: الزبون يفتحها من «قصصي».') as string}
                                className="inline-block mt-0.5 px-1.5 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-400/30 text-emerald-300 font-arabic text-[10px] font-bold"
                              >
                                🎁 {t('admin.granted_copy', 'نسخة بحساب زبون')}
                              </span>
                            )}
                            {/* Says out loud what the disabled print button only
                                implies: there is a cover here and nothing else. */}
                            {b.coverOnly && (
                              <p className="font-arabic text-amber-400/80 text-[11px]">
                                {t('admin.cover_only', 'غلاف فقط — بدون صفحات تلوين')}
                              </p>
                            )}
                          </div>
                        </div>

                        {/* Why this one is off the site, on the card itself. */}
                        {b.needsPermission && !b.showcase && !b.showcaseStories && (
                          <p className="font-arabic text-amber-300 text-[11px] font-bold mb-1.5">
                            🔒 {t('admin.card_needs_consent', 'بانتظار إذن العائلة')}
                          </p>
                        )}

                        {/* Publish toggles — every book with somewhere to save
                            the flag gets both. Green = live on that surface. */}
                        <div className={`grid grid-cols-2 gap-1.5 ${b.noPublish ? 'hidden' : ''}`}>
                          {([
                            { surface: 'home' as const, on: !!b.showcase, icon: '🏠',
                              labelOn: t('admin.showcase_on', 'ظاهر في الرئيسية'),
                              labelOff: t('admin.showcase_off', 'أظهره في الرئيسية') },
                            { surface: 'stories' as const, on: !!b.showcaseStories, icon: '📚',
                              labelOn: t('admin.stories_on', 'ظاهر في صفحة القصص'),
                              labelOff: t('admin.stories_off', 'أظهره في صفحة القصص') },
                          ]).map((s) => (
                            <button
                              key={s.surface}
                              type="button"
                              role="switch"
                              aria-checked={s.on}
                              onClick={() => toggleVisibility(b, s.surface)}
                              disabled={visBusy === `${b.storyId || b.demoKey}:${s.surface}`}
                              className={`flex items-center justify-center gap-1 px-2 py-1 rounded-lg font-arabic text-[11px] border transition-colors disabled:opacity-50 ${
                                s.on
                                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                                  : 'bg-white/5 border-white/10 text-white/55 hover:border-white/25'
                              }`}
                            >
                              {s.icon} {s.on ? s.labelOn : s.labelOff}
                            </button>
                          ))}
                        </div>

                        {/* Badge on the home-page card. Only meaningful once the
                            book is actually on the home page, so it appears with
                            the toggle. Re-picking the active one clears it. */}
                        {b.showcase && (
                          <div className="grid grid-cols-3 gap-1.5">
                            {HOME_TAGS.map((tag) => {
                              const on = b.homeTag === tag;
                              const label = tag === 'bestseller'
                                ? t('bestsellers.tag_best_seller', 'الأكثر مبيعاً')
                                : tag === 'new'
                                  ? t('bestsellers.tag_new', 'جديد')
                                  : t('bestsellers.tag_featured', 'مميز');
                              return (
                                <button
                                  key={tag}
                                  type="button"
                                  aria-pressed={on}
                                  onClick={() => setHomeTag(b, tag)}
                                  disabled={visBusy === `${b.storyId || b.demoKey}:tag`}
                                  title={t('admin.tag_hint', 'الشارة على بطاقة الصفحة الرئيسية')}
                                  className={`px-1.5 py-1 rounded-lg font-arabic text-[10px] border transition-colors disabled:opacity-50 ${
                                    on
                                      ? 'bg-gold-500/20 border-gold-500/50 text-gold-300'
                                      : 'bg-white/5 border-white/10 text-white/45 hover:border-white/25'
                                  }`}
                                >
                                  {label}
                                </button>
                              );
                            })}
                          </div>
                        )}

                        <div className="grid grid-cols-2 gap-2">
                          <Link
                            to={b.viewHref}
                            className="flex items-center justify-center gap-1.5 px-2 py-2 bg-white/5 hover:bg-white/10 text-white/80 border border-white/15 rounded-xl font-arabic font-bold text-xs transition"
                          >
                            <Eye className="w-3.5 h-3.5" /> {t('admin.book_show', 'عرض')}
                          </Link>
                          <button
                            type="button"
                            onClick={() => handlePrintBook(b)}
                            disabled={printingBookKey === b.key || !b.canPrint || !!(canBuildPrint && !canBuildPrint.ok && !b.isColoring)}
                            title={
                              canBuildPrint && !canBuildPrint.ok && !b.isColoring
                                // Firing this at a box that cannot finish the build
                                // returned a 500 the console showed as a bare failed
                                // request. Say it here instead.
                                ? (t('admin.batch_prepare_blocked', 'الخادم الحالي ({{limit}}MB) لا تكفيه ذاكرته لبناء ملف طباعة — يحتاج ~{{need}}MB. جهّزها من الجهاز أو ارفع حجم الخادم.', { limit: canBuildPrint.limitMb ?? '؟', need: canBuildPrint.needMb ?? 768 }) as string)
                                : b.canPrint
                                ? t('admin.book_print_help', 'تجهيز ملف الطباعة (PDF) وفتحه')
                                : t('admin.book_print_missing', 'ينقص هذا الكتاب صور — لا يمكن تجهيز الطباعة')
                            }
                            className="flex items-center justify-center gap-1.5 px-2 py-2 bg-gold-500 text-[#0a1628] rounded-xl font-arabic font-bold text-xs hover:bg-gold-400 transition disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            {printingBookKey === b.key
                              ? `⏳ ${t('admin.book_printing', 'جاري...')}`
                              : <>🖨️ {t('admin.book_print', 'طباعة')}</>}
                          </button>
                        </div>

                        {/* Put this book into a customer's account. */}
                        <button
                          type="button"
                          onClick={() => openGift(b)}
                          className="w-full flex items-center justify-center gap-1.5 px-2 py-2 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 rounded-xl font-arabic font-bold text-xs transition"
                        >
                          🎁 {t('admin.book_gift', 'أرسله لحساب عميل')}
                        </button>
                      </div>
                    ))}
                  </div>
                  </div>
                  ))}
                  </div>
                )}
              </div>
            ) : null}
          </div>
        </div>

      </div>
      
      {previewOrder && (
        <OrderPreview
          interior={previewOrder.order.printInteriorUrl}
          cover={previewOrder.order.printCoverUrl}
          pages={[
            previewOrder.order.storyId?.generatedCover,
            ...(previewOrder.order.storyId?.generatedImages || []),
          ].filter(Boolean)}
          childName={previewOrder.order.storyId?.childName}
          initialTab={previewOrder.tab}
          onClose={() => setPreviewOrder(null)}
        />
      )}

      {/* Story Editor Modal */}
      {editingStory !== null && settings?.themes[editingStory] && createPortal((
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-dark-900/90 backdrop-blur-sm" onClick={() => setEditingStory(null)} />
          <div className="relative w-full max-w-4xl max-h-[90vh] overflow-y-auto glass-card p-8 border-gold-500/30 animate-scale-in">
            
            {/* Header */}
            <div className="flex items-center justify-between mb-6">
              <h2 className="font-arabic font-black text-white text-2xl">
                {t('admin.ed_title')}: {settings.themes[editingStory].label} {settings.themes[editingStory].emoji}
              </h2>
              <span className="text-white/40 text-sm font-arabic">{t('admin.ed_pages_count', { n: draftPages.length })}</span>
            </div>

            <p className="font-arabic text-white/50 text-sm mb-6 bg-gold-500/10 border border-gold-500/20 rounded-xl px-4 py-3">
              {t('admin.ed_hint_before')} <code className="text-gold-400 font-mono">{'{{name}}'}</code> {t('admin.ed_hint_after')}
              {draftPages.length === 0 && <span className="block mt-1 text-white/40">{t('admin.ed_hint_empty')}</span>}
            </p>

            {/* Pages List */}
            <div className="space-y-5">
              {draftPages.map((page, pIndex) => (
                <div key={pIndex} className="p-5 bg-white/5 rounded-2xl border border-white/10">
                  <div className="flex items-center justify-between mb-3">
                    <h4 className="font-arabic font-bold text-gold-500">{t('admin.ed_page_n', { n: pIndex + 1 })}</h4>
                    <button 
                      onClick={() => {
                        setDraftPages(prev => prev.filter((_, i) => i !== pIndex));
                      }}
                      className="text-red-400 text-xs hover:text-red-300 transition-colors px-2 py-1 rounded hover:bg-red-500/10"
                    >
                      {t('admin.ed_delete_page')}
                    </button>
                  </div>

                  {/* Text */}
                  <label className="block font-arabic text-white/60 text-xs mb-1">{t('admin.ed_text_label')}</label>
                  <textarea
                    className="magic-input w-full min-h-[110px] mb-3 font-arabic leading-relaxed"
                    value={page.text}
                    onChange={(e) => {
                      const updated = [...draftPages];
                      updated[pIndex] = { ...updated[pIndex], text: e.target.value };
                      setDraftPages(updated);
                    }}
                    placeholder={t('admin.ed_text_ph', { n: pIndex + 1, token: '{{name}}' })}
                  />

                  {/* Image URL */}
                  <label className="block font-arabic text-white/60 text-xs mb-1">{t('admin.ed_image_label')}</label>
                  <input
                    type="text"
                    className="magic-input w-full font-mono text-sm"
                    dir="ltr"
                    value={page.imageSrc}
                    onChange={(e) => {
                      const updated = [...draftPages];
                      updated[pIndex] = { ...updated[pIndex], imageSrc: e.target.value };
                      setDraftPages(updated);
                    }}
                    placeholder="/images/story/page01.png  or  https://..."
                  />
                  {page.imageSrc && (
                    <img
                      src={page.imageSrc}
                      alt={t('admin.ed_page_n', { n: pIndex + 1 })}
                      className="mt-3 w-full max-h-48 object-cover rounded-xl opacity-80"
                      onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }}
                    />
                  )}
                </div>
              ))}

              {draftPages.length === 0 && (
                <div className="text-center py-12 text-white/30 font-arabic">
                  {t('admin.ed_empty')}
                </div>
              )}
            </div>

            {/* Advanced Utilities Row */}
            <div className="flex flex-col sm:flex-row items-center justify-between gap-4 mt-8 pt-4 border-t border-white/5">
              <button
                onClick={() => {
                  if (window.confirm(t('admin.ed_clear_confirm'))) {
                    setDraftPages([]);
                  }
                }}
                className="text-red-400 hover:text-red-300 text-sm font-arabic transition-colors flex items-center gap-1"
              >
                {t('admin.ed_clear')}
              </button>
              <button
                onClick={() => {
                  if (window.confirm(t('admin.ed_import_confirm'))) {
                    const defaults = loadDefaultPages(settings.themes[editingStory].id);
                    setDraftPages(defaults);
                  }
                }}
                className="text-gold-500 hover:text-gold-400 text-sm font-arabic transition-colors flex items-center gap-1"
              >
                {t('admin.ed_import')}
              </button>
            </div>

            {/* Footer Buttons */}
            <div className="flex gap-4 mt-6 pt-6 border-t border-white/10">
              <button
                onClick={() => {
                  setDraftPages(prev => [...prev, { text: '', imageSrc: '' }]);
                }}
                className="flex-1 py-3 rounded-xl bg-white/5 text-white font-arabic hover:bg-white/10 transition-colors border border-white/10"
              >
                {t('admin.ed_add')}
              </button>
              <button
                onClick={() => setEditingStory(null)}
                className="px-6 py-3 rounded-xl bg-white/5 text-white/50 font-arabic hover:bg-white/10 transition-colors"
              >
                {t('common.cancel')}
              </button>
              <button
                onClick={() => {
                  // Merge draft pages back into settings and save
                  const newThemes = settings.themes.map((t: any, i: number) =>
                    i === editingStory ? { ...t, pages: draftPages } : t
                  );
                  const newSettings = { ...settings, themes: newThemes };
                  saveSettings(newSettings);
                  setSettings(newSettings);
                  setEditingStory(null);
                }}
                className="flex-1 py-3 rounded-xl bg-gold-500 text-dark-900 font-bold font-arabic hover:bg-gold-400 transition-colors"
              >
                {t('admin.ed_save')}
              </button>
            </div>
          </div>
        </div>
      ), document.body)}

      {/* Customer profile modal — opened by clicking a message. */}
      {customer && (
        <Modal onClose={() => setCustomer(null)} closeLabel={t('admin.close', 'إغلاق')}>

            <h3 className="font-arabic font-black text-white text-xl mb-1 pr-10">
              👤 {customer.user?.name || customer.email}
            </h3>
            <a href={`mailto:${customer.email}`} className="font-sans text-gold-500 text-sm hover:underline" dir="ltr">{customer.email}</a>

            {customerLoading ? (
              <p className="font-arabic text-white/50 text-center py-10">{t('admin.loading')}</p>
            ) : (
              <div className="mt-5 space-y-5">
                {/* Stat tiles */}
                <div className="grid grid-cols-3 gap-3">
                  {[
                    { n: customer.ordersCount ?? 0, label: t('admin.books_label', 'الكتب') },
                    { n: customer.storiesCount ?? 0, label: t('admin.stories_label', 'القصص') },
                    { n: customer.messagesCount ?? 0, label: t('admin.messages_label', 'الرسائل') },
                  ].map((s, i) => (
                    <div key={i} className="bg-white/5 rounded-xl border border-white/10 p-3 text-center">
                      <div className="font-arabic font-black text-gold-500 text-2xl">{s.n}</div>
                      <div className="font-arabic text-white/50 text-xs mt-0.5">{s.label}</div>
                    </div>
                  ))}
                </div>

                {/* Account details */}
                <div className="bg-white/5 rounded-xl border border-white/10 p-4">
                  <h4 className="font-arabic text-white/50 text-xs mb-3">{t('admin.customer_account', 'حساب العميل')}</h4>
                  {customer.user ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-y-2 gap-x-4 font-arabic text-sm">
                      <div className="text-white/60">{t('admin.name')}: <span className="text-white font-bold">{customer.user.name}</span></div>
                      {customer.user.phone && <div className="text-white/60" dir="ltr">{t('admin.phone_label', 'الهاتف')}: <span className="text-white">{customer.user.phone}</span></div>}
                      {customer.user.location && <div className="text-white/60">{t('admin.location_label', 'الموقع')}: <span className="text-white">{customer.user.location}</span></div>}
                      <div className="text-white/60">{t('admin.role_label', 'الصلاحية')}: <span className="text-white">{customer.user.role}</span></div>
                      {customer.user.createdAt && <div className="text-white/60">{t('admin.registered_label', 'مسجّل منذ')}: <span className="text-white">{new Date(customer.user.createdAt).toLocaleDateString(i18n.language === 'ar' ? 'ar-EG' : i18n.language === 'he' ? 'he-IL' : 'en-US')}</span></div>}
                      {customer.user.lastLoginAt && <div className="text-white/60">{t('admin.last_login_label', 'آخر دخول')}: <span className="text-white">{new Date(customer.user.lastLoginAt).toLocaleDateString(i18n.language === 'ar' ? 'ar-EG' : i18n.language === 'he' ? 'he-IL' : 'en-US')}</span></div>}
                    </div>
                  ) : (
                    <p className="font-arabic text-white/40 text-sm">{t('admin.no_account', 'لا يوجد حساب مسجّل بهذا البريد (رسالة من زائر).')}</p>
                  )}
                </div>

                {/* Orders / books */}
                <div>
                  <h4 className="font-arabic text-white/50 text-xs mb-2">📦 {t('admin.orders_title')} ({customer.ordersCount ?? 0})</h4>
                  {customer.orders?.length ? (
                    <div className="flex flex-col gap-2">
                      {customer.orders.map((o: any) => (
                        <div key={o._id} className="bg-dark-700/60 rounded-xl border border-white/5 p-3 flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <div className="font-arabic text-white text-sm font-bold truncate">
                              {o.storyId?.childName || t('admin.no_name')}
                              {o.storyId?.theme && <span className="text-white/40 font-normal"> · {t(`step2.theme_${o.storyId.theme}`, { defaultValue: o.storyId.theme }) as string}</span>}
                            </div>
                            <div className="font-arabic text-white/40 text-xs mt-0.5">
                              {o.storyId?.bookPackage ? (t(`step3.pkg_${o.storyId.bookPackage}`, { defaultValue: o.storyId.bookPackage }) as string) : ''} · {new Date(o.createdAt).toLocaleString(i18n.language === 'ar' ? 'ar-EG' : i18n.language === 'he' ? 'he-IL' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' })}
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className={`text-xs font-bold px-2 py-1 rounded-lg ${isSettled(o) ? 'bg-green-500/20 text-green-400' : 'bg-gold-500/20 text-gold-500'}`}>
                              {payLabel(o)}
                            </span>
                            <span className="font-arabic text-white/60 text-xs whitespace-nowrap">{formatMoney(o.totalPrice, o.currency)}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="font-arabic text-white/40 text-sm">{t('admin.no_orders_customer', 'لا توجد طلبات لهذا العميل.')}</p>
                  )}
                </div>

                {/* Their messages */}
                <div>
                  <h4 className="font-arabic text-white/50 text-xs mb-2">✉️ {t('admin.tab_messages', 'الرسائل')} ({customer.messagesCount ?? 0})</h4>
                  <div className="flex flex-col gap-2">
                    {customer.messages?.map((mm: any) => (
                      <div key={mm._id} className="bg-dark-700/60 rounded-xl border border-white/5 p-3">
                        <div className="font-arabic text-gold-500 text-xs font-bold">{mm.subject || '—'} <span className="text-white/30 font-normal">· {new Date(mm.createdAt).toLocaleDateString(i18n.language === 'ar' ? 'ar-EG' : i18n.language === 'he' ? 'he-IL' : 'en-US')}</span></div>
                        <p className="font-arabic text-white/70 text-sm mt-1 whitespace-pre-wrap leading-relaxed">{mm.message}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
        </Modal>
      )}
    </div>
  );
}

/** Compact on/off switch for a single owner-controlled wizard feature. */
function FlagSwitch({ on, label, help, onToggle }: { on: boolean; label: string; help: string; onToggle: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={onToggle}
      className={`flex-1 flex items-start gap-2.5 text-right p-2.5 rounded-lg border transition-colors ${
        on ? 'bg-emerald-500/10 border-emerald-500/40' : 'bg-white/5 border-white/10 hover:border-white/25'
      }`}
    >
      <span className={`relative shrink-0 mt-0.5 w-9 h-5 rounded-full transition-colors ${on ? 'bg-emerald-500' : 'bg-white/20'}`}>
        <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-paper transition-all ${on ? 'left-[18px]' : 'left-0.5'}`} />
      </span>
      <span className="min-w-0">
        <span className="block font-arabic text-white text-xs font-bold leading-snug">{label}</span>
        <span className="block font-arabic text-white/45 text-[11px] mt-0.5 leading-snug">{help}</span>
      </span>
    </button>
  );
}
