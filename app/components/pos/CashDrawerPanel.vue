<script setup lang="ts">
// The register's cash drawer: open it with an opening balance, see the cash on hand, add or take
// out cash, and count it at the end (blind: the cashier counts before seeing what was expected).
// With handover counts on, a new cashier counts the last cashier's drawer to take it over.
import type { CashCloseReason, CashCountPayload, CashDrawerReport, CashDrawerState } from '~/services/PosService'

type Mode = 'open' | 'manage' | 'count' | 'takeover' | 'after-hours'
type Step = 'open' | 'manage' | 'movement' | 'movement-approve' | 'who' | 'count' | 'count-approve' | 'report'

const props = withDefaults(defineProps<{
  drawer: CashDrawerState
  mode: Mode
  required?: boolean // sales wait on this: no close button, only "Lock register"
  deviceName?: string
  cashierName?: string
}>(), { required: false, deviceName: '', cashierName: '' })

const emit = defineEmits<{
  update: [drawer: CashDrawerState]
  close: []
  lock: []
}>()

const service = useDevicePosService()

const money = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', minimumFractionDigits: 2, maximumFractionDigits: 2 })
const peso = (n: number | null | undefined) => money.format(Number(n) || 0)

// ── Step ────────────────────────────────────────────────────────────────
const step = ref<Step>(({ open: 'open', manage: 'manage', count: 'count', takeover: 'count', 'after-hours': 'who' } as const)[props.mode])
const closeReason = ref<CashCloseReason>('end_of_day')

const session = computed(() => props.drawer.session)
const busy = ref(false)
const error = ref('')

const titles: Record<Step, { title: string; sub: string; icon: string }> = {
  open: { title: 'Open the cash drawer', sub: 'Count the cash in the drawer before the first sale.', icon: 'heroicons:inbox-arrow-down' },
  manage: { title: 'Cash on hand', sub: 'What the drawer should hold right now.', icon: 'heroicons:banknotes' },
  movement: { title: 'Cash in or out', sub: 'Cash that moves without a sale.', icon: 'heroicons:arrows-right-left' },
  'movement-approve': { title: 'Manager approval', sub: 'Taking cash out needs a manager or the owner.', icon: 'heroicons:shield-check' },
  who: { title: 'Count the drawer', sub: 'The cafe is closed. Choose who is counting.', icon: 'heroicons:user-circle' },
  count: { title: 'Count the drawer', sub: 'Count everything in the drawer. The expected amount shows after.', icon: 'heroicons:calculator' },
  'count-approve': { title: 'Manager approval', sub: 'The count is off by more than the limit.', icon: 'heroicons:shield-check' },
  report: { title: 'Drawer counted', sub: 'Keep this summary with the cash.', icon: 'heroicons:document-check' },
}
const head = computed(() => {
  if (props.mode === 'takeover' && step.value === 'count') {
    return { ...titles.count, title: 'Take over the drawer', sub: `${session.value?.opened_by || 'Another cashier'} still has this drawer. Count it to make it yours.` }
  }
  return titles[step.value]
})

const closeButton = ref<HTMLButtonElement | null>(null)
onMounted(() => closeButton.value?.focus())

function dismiss() {
  if (busy.value) return
  if (step.value === 'report' || !props.required) emit('close')
}

function apiError(e: any, fallback: string) {
  return e?.data?.message || (navigator.onLine ? fallback : 'No internet connection.')
}

// ── Open ────────────────────────────────────────────────────────────────
const openingFloat = ref<string>(props.drawer.suggested_float != null ? String(props.drawer.suggested_float) : '')
const quickFloats = [500, 1000, 2000, 3000]

async function submitOpen() {
  const amount = Number(openingFloat.value)
  if (openingFloat.value === '' || Number.isNaN(amount) || amount < 0) {
    error.value = 'Enter the opening balance. Enter 0 if the drawer is empty.'
    return
  }
  busy.value = true
  error.value = ''
  try {
    const res = await service.openCashDrawer(amount)
    emit('update', res.drawer)
    emit('close')
  } catch (e: any) {
    if (e?.data?.drawer) emit('update', e.data.drawer)
    error.value = apiError(e, 'The drawer could not be opened.')
  } finally {
    busy.value = false
  }
}

// ── Cash in / out ───────────────────────────────────────────────────────
const movementType = ref<'cash_in' | 'cash_out'>('cash_in')
const movementAmount = ref('')
const movementReason = ref('')
const reasonChips = computed(() => movementType.value === 'cash_in'
  ? ['More coins for change', 'Cash from the safe']
  : ['Paid a supplier', 'Moved to the safe', 'Bought supplies'])

const approvalError = ref('')
const attemptsLeft = ref<number | null>(null)
const rejectKey = ref(0)

function startMovement(type: 'cash_in' | 'cash_out') {
  movementType.value = type
  movementAmount.value = ''
  movementReason.value = ''
  error.value = ''
  step.value = 'movement'
}

function validMovement() {
  const amount = Number(movementAmount.value)
  if (!movementAmount.value || Number.isNaN(amount) || amount <= 0) {
    error.value = 'Enter an amount more than ₱0.'
    return false
  }
  if (!movementReason.value.trim()) {
    error.value = 'Give a reason.'
    return false
  }
  if (movementType.value === 'cash_out' && session.value && amount > session.value.expected_cash) {
    error.value = `The drawer should only hold ${peso(session.value.expected_cash)}.`
    return false
  }
  return true
}

async function submitMovement(managerUuid?: string, managerPin?: string) {
  if (!validMovement()) return
  if (movementType.value === 'cash_out' && !managerUuid) {
    approvalError.value = ''
    attemptsLeft.value = null
    step.value = 'movement-approve'
    return
  }
  busy.value = true
  error.value = ''
  approvalError.value = ''
  try {
    const res = await service.addCashMovement(movementType.value, Number(movementAmount.value), movementReason.value.trim(), managerUuid, managerPin)
    emit('update', res.drawer)
    step.value = 'manage'
  } catch (e: any) {
    if (e?.data?.drawer) emit('update', e.data.drawer)
    if (step.value === 'movement-approve') {
      approvalError.value = apiError(e, 'Could not record it.')
      attemptsLeft.value = e?.data?.attempts_left ?? null
      rejectKey.value++
    } else {
      error.value = apiError(e, 'Could not record it.')
    }
  } finally {
    busy.value = false
  }
}

// ── Who is counting (after hours) ───────────────────────────────────────
const counterUuid = ref('')
const counterPin = ref('')
const counter = computed(() => props.drawer.counters.find(c => c.uuid === counterUuid.value))

function confirmCounter() {
  if (!counterUuid.value) { error.value = 'Choose who is counting.'; return }
  if (counterPin.value.length < 4) { error.value = 'Enter your PIN.'; return }
  error.value = ''
  step.value = 'count'
}

// ── Count ───────────────────────────────────────────────────────────────
// Philippine bills and coins, down to 1 centavo. ₱20 bills and coins are counted together.
const DENOMINATIONS = [
  { value: 1000, kind: 'bill' }, { value: 500, kind: 'bill' }, { value: 200, kind: 'bill' },
  { value: 100, kind: 'bill' }, { value: 50, kind: 'bill' }, { value: 20, kind: 'bill' },
  { value: 10, kind: 'coin' }, { value: 5, kind: 'coin' }, { value: 1, kind: 'coin' }, { value: 0.25, kind: 'coin' },
  { value: 0.1, kind: 'coin' }, { value: 0.05, kind: 'coin' }, { value: 0.01, kind: 'coin' },
] as const

const countBy = ref<'pieces' | 'total'>('pieces')
const pieces = reactive<Record<string, string>>(Object.fromEntries(DENOMINATIONS.map(d => [String(d.value), ''])))
const totalInput = ref('')
const countNote = ref('')

const piecesTotal = computed(() => DENOMINATIONS.reduce((sum, d) => sum + d.value * (parseInt(pieces[String(d.value)] || '0', 10) || 0), 0))
const countedCash = computed(() => countBy.value === 'pieces' ? Math.round(piecesTotal.value * 100) / 100 : Number(totalInput.value))
const varianceInfo = ref<{ variance: number; limit: number } | null>(null)

function denomLabel(v: number) {
  return v < 1 ? `${Math.round(v * 100)}¢` : `₱${v.toLocaleString('en-PH')}`
}

function startCount(reason: CashCloseReason) {
  closeReason.value = reason
  error.value = ''
  step.value = 'count'
}

function countPayload(managerUuid?: string, managerPin?: string): CashCountPayload {
  const denominations = countBy.value === 'pieces'
    ? Object.fromEntries(Object.entries(pieces).filter(([, n]) => parseInt(n || '0', 10) > 0).map(([v, n]) => [v, parseInt(n, 10)]))
    : undefined
  return {
    counted_cash: countedCash.value,
    close_reason: props.mode === 'takeover' ? 'handover' : closeReason.value,
    ...(denominations && Object.keys(denominations).length ? { denominations } : {}),
    ...(countNote.value.trim() ? { note: countNote.value.trim() } : {}),
    ...(managerUuid ? { manager_uuid: managerUuid, manager_pin: managerPin } : {}),
    ...(props.mode === 'after-hours' ? { staff_uuid: counterUuid.value, staff_pin: counterPin.value } : {}),
  }
}

const report = ref<CashDrawerReport | null>(null)

async function submitCount(managerUuid?: string, managerPin?: string) {
  if (countBy.value === 'total' && (totalInput.value === '' || Number.isNaN(Number(totalInput.value)) || Number(totalInput.value) < 0)) {
    error.value = 'Enter the total you counted.'
    return
  }
  busy.value = true
  error.value = ''
  approvalError.value = ''
  try {
    const payload = countPayload(managerUuid, managerPin)
    const res = props.mode === 'takeover' ? await service.takeOverCashDrawer(payload) : await service.closeCashDrawer(payload)
    report.value = res.report
    emit('update', res.drawer)
    step.value = 'report'
  } catch (e: any) {
    const data = e?.data
    if (data?.drawer) emit('update', data.drawer)
    if (data?.requires_approval) {
      varianceInfo.value = { variance: data.variance, limit: data.limit }
      attemptsLeft.value = null
      step.value = 'count-approve'
    } else if (step.value === 'count-approve') {
      approvalError.value = apiError(e, 'The count could not be saved.')
      attemptsLeft.value = data?.attempts_left ?? null
      rejectKey.value++
    } else {
      // After hours, a wrong PIN sends the counter back to enter it again.
      const status = e?.response?.status ?? e?.status
      if (props.mode === 'after-hours' && (status === 423 || (data && 'attempts_left' in data))) {
        counterPin.value = ''
        step.value = 'who'
      }
      error.value = apiError(e, 'The count could not be saved.')
    }
  } finally {
    busy.value = false
  }
}

// ── Report ──────────────────────────────────────────────────────────────
function varianceText(v: number | null | undefined) {
  const n = Number(v) || 0
  if (n === 0) return 'Exact'
  return `${n < 0 ? 'Short' : 'Over'} ${peso(Math.abs(n))}`
}

function varianceTone(v: number | null | undefined) {
  const n = Number(v) || 0
  if (n === 0) return 'text-emerald-800 bg-emerald-50 border-emerald-200'
  return n < 0 ? 'text-red-800 bg-red-50 border-red-200' : 'text-amber-900 bg-amber-50 border-amber-200'
}

const movementLabels = { cash_in: 'Cash in', cash_out: 'Cash out', refund: 'Refund' } as const

function fmtTime(iso: string | null) {
  return iso ? new Date(iso).toLocaleString('en-PH', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string))
}

// A small printout for the drawer, in its own window so the register screen is untouched.
function printReport() {
  const r = report.value
  if (!r) return
  const row = (label: string, value: string, bold = false) => `<tr${bold ? ' class="b"' : ''}><td>${escapeHtml(label)}</td><td class="r">${escapeHtml(value)}</td></tr>`
  const denoms = r.denominations
    ? Object.entries(r.denominations).sort((a, b) => Number(b[0]) - Number(a[0]))
        .map(([v, n]) => row(`${denomLabel(Number(v))} x ${n}`, peso(Number(v) * n))).join('')
    : ''
  const moves = r.movements.map(m => row(`${movementLabels[m.type]}${m.receipt_number ? ' #' + m.receipt_number : ''}${m.reason ? ': ' + m.reason : ''}`, (m.type === 'cash_in' ? '+' : '-') + peso(m.amount))).join('')
  const html = `<!doctype html><html><head><title>Drawer count</title><style>
    body{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;width:72mm;margin:0 auto;padding:8px;color:#000}
    h1{font-size:14px;text-align:center;margin:0 0 4px} p{margin:0;text-align:center}
    table{width:100%;border-collapse:collapse;margin-top:6px} td{padding:1px 0;vertical-align:top} .r{text-align:right}
    .sep{border-top:1px dashed #000;margin:6px 0} .b td{font-weight:bold}
  </style></head><body>
    <h1>CASH DRAWER COUNT</h1>
    <p>${escapeHtml(props.deviceName || r.device_name || '')}</p>
    <p>${escapeHtml(r.close_reason === 'handover' ? 'Handover' : 'End of day')}</p>
    <div class="sep"></div>
    <table>
      ${row('Opened', fmtTime(r.opened_at))}${row('Opened by', r.opened_by || '')}
      ${row('Closed', fmtTime(r.closed_at))}${row('Counted by', r.closed_by || '')}
    </table>
    <div class="sep"></div>
    <table>
      ${row('Opening balance', peso(r.opening_float))}
      ${row(`Cash sales (${r.totals.cash_sales_count})`, '+' + peso(r.totals.cash_sales))}
      ${row('Cash in', '+' + peso(r.totals.cash_in))}
      ${row('Cash out', '-' + peso(r.totals.cash_out))}
      ${row('Refunds and voids', '-' + peso(r.totals.refunds))}
      ${row('Expected closing', peso(r.expected_cash), true)}
      ${row('Closing balance', peso(r.counted_cash), true)}
      ${row('Difference', varianceText(r.variance), true)}
    </table>
    ${r.approved_by ? `<p style="text-align:left;margin-top:4px">Approved by ${escapeHtml(r.approved_by)}</p>` : ''}
    ${r.close_note ? `<p style="text-align:left">Note: ${escapeHtml(r.close_note)}</p>` : ''}
    <div class="sep"></div>
    <table>${row('Card sales', peso(r.totals.card_sales))}${row('E-wallet sales', peso(r.totals.ewallet_sales))}</table>
    ${denoms ? `<div class="sep"></div><table>${denoms}</table>` : ''}
    ${moves ? `<div class="sep"></div><table>${moves}</table>` : ''}
    <div class="sep"></div>
    <p>Signature: ____________________</p>
  </body></html>`
  const w = window.open('', '_blank', 'width=420,height=640')
  if (!w) return
  w.document.write(html)
  w.document.close()
  w.focus()
  w.print()
}
</script>

<template>
  <div
    role="dialog"
    aria-modal="true"
    aria-labelledby="drawer-title"
    class="drawer-backdrop fixed inset-0 z-50 flex items-center justify-center bg-[#2d201b]/55 p-3 sm:p-6 print:hidden"
    @click.self="dismiss"
  >
    <div class="drawer-sheet relative w-full max-w-xl max-h-[94vh] flex flex-col bg-white rounded-2xl overflow-hidden">
      <!-- Header -->
      <header class="shrink-0 flex items-center gap-4 pl-6 pr-3 py-4 border-b border-[#EADFD3]">
        <span class="flex size-11 shrink-0 items-center justify-center rounded-xl bg-[#F6E4D6] text-[#A96746]">
          <Icon :name="head.icon" class="w-5 h-5" />
        </span>
        <div class="min-w-0 flex-1">
          <h2 id="drawer-title" class="font-display text-xl font-semibold text-[#2d201b] leading-tight">{{ head.title }}</h2>
          <p class="text-sm text-[#6B5048] mt-0.5">{{ head.sub }}</p>
        </div>
        <button
          v-if="!required || step === 'report'"
          ref="closeButton"
          type="button"
          aria-label="Close"
          class="w-11 h-11 shrink-0 rounded-full text-[#8A6E64] hover:text-[#2d201b] hover:bg-[#F3EBE2] flex items-center justify-center transition-colors"
          @click="dismiss"
        >
          <Icon name="heroicons:x-mark" class="w-6 h-6" />
        </button>
      </header>

      <div class="flex-1 min-h-0 overflow-y-auto drawer-scroll px-5 sm:px-6 py-5">
        <!-- ── OPEN ── -->
        <form v-if="step === 'open'" class="flex flex-col gap-4" @submit.prevent="submitOpen">
          <p v-if="cashierName" class="text-sm text-[#6B5048]">Signed in as <span class="font-semibold text-[#2d201b]">{{ cashierName }}</span></p>
          <div>
            <label for="opening-float" class="block text-sm font-semibold text-[#2d201b] mb-1.5">Opening balance</label>
            <div class="relative">
              <span class="absolute left-4 top-1/2 -translate-y-1/2 text-xl font-semibold text-[#8A6E64]">₱</span>
              <input
                id="opening-float"
                v-model="openingFloat"
                type="number"
                inputmode="decimal"
                min="0"
                step="0.01"
                autofocus
                class="w-full h-14 pl-10 pr-4 rounded-xl border border-[#E2D5C8] bg-white text-2xl font-semibold tabular-nums text-[#2d201b] focus:outline-none focus:border-[#7B5A50] focus:ring-1 focus:ring-[#7B5A50]"
                placeholder="0.00"
              />
            </div>
            <p v-if="drawer.suggested_float != null" class="mt-1.5 text-xs text-[#6B5048]">
              Filled in from the last handover count. Change it if the drawer holds something else.
            </p>
          </div>
          <div class="flex flex-wrap gap-2">
            <button
              v-for="q in quickFloats"
              :key="q"
              type="button"
              class="key h-11 px-4 rounded-xl border border-[#E2D5C8] bg-white text-sm font-semibold text-[#2d201b] tabular-nums"
              @click="openingFloat = String(q)"
            >{{ peso(q) }}</button>
          </div>
          <p v-if="error" role="alert" class="text-sm font-semibold text-red-800">{{ error }}</p>
          <div class="grid gap-2" :class="required ? 'grid-cols-[auto_1fr]' : 'grid-cols-1'">
            <button
              v-if="required"
              type="button"
              :disabled="busy"
              class="h-14 px-4 rounded-xl border border-[#D6C5B8] bg-white text-sm font-semibold text-[#2d201b] hover:bg-[#F3EBE2] disabled:opacity-50"
              @click="emit('lock')"
            >Lock register</button>
            <button type="submit" :disabled="busy" class="h-14 rounded-xl bg-[#7B5A50] hover:bg-[#65463D] text-white font-semibold text-base flex items-center justify-center gap-2 disabled:opacity-60">
              <Icon v-if="busy" name="heroicons:arrow-path" class="w-5 h-5 animate-spin" />
              Open drawer
            </button>
          </div>
        </form>

        <!-- ── MANAGE ── -->
        <section v-else-if="step === 'manage' && session" class="flex flex-col gap-4">
          <div v-if="session.is_today === false" role="alert" class="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            This drawer was opened on {{ fmtTime(session.opened_at) }} and never closed. Count and close it, then open a new one for today.
          </div>
          <div class="rounded-2xl border border-[#EADFD3] bg-[#FBF7F2] px-5 py-4">
            <p class="text-xs font-bold uppercase tracking-wider text-[#8A6E64]">Expected in drawer</p>
            <p class="mt-1 font-display text-4xl font-semibold tabular-nums text-[#2d201b]">{{ peso(session.expected_cash) }}</p>
            <p class="mt-1 text-xs text-[#6B5048]">Opened {{ fmtTime(session.opened_at) }}<template v-if="session.opened_by"> by {{ session.opened_by }}</template></p>
          </div>
          <dl class="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 text-sm">
            <dt class="text-[#6B5048]">Opening balance</dt><dd class="text-right tabular-nums font-medium">{{ peso(session.opening_float) }}</dd>
            <dt class="text-[#6B5048]">Cash sales ({{ session.totals.cash_sales_count }})</dt><dd class="text-right tabular-nums font-medium text-emerald-800">+{{ peso(session.totals.cash_sales) }}</dd>
            <dt class="text-[#6B5048]">Cash in</dt><dd class="text-right tabular-nums font-medium text-emerald-800">+{{ peso(session.totals.cash_in) }}</dd>
            <dt class="text-[#6B5048]">Cash out</dt><dd class="text-right tabular-nums font-medium text-red-800">-{{ peso(session.totals.cash_out) }}</dd>
            <dt class="text-[#6B5048]">Refunds and voids</dt><dd class="text-right tabular-nums font-medium text-red-800">-{{ peso(session.totals.refunds) }}</dd>
            <dt class="col-span-2 my-1 border-t border-dashed border-[#E2D5C8]" />
            <dt class="text-[#8A6E64]">Card sales (not in drawer)</dt><dd class="text-right tabular-nums text-[#8A6E64]">{{ peso(session.totals.card_sales) }}</dd>
            <dt class="text-[#8A6E64]">E-wallet sales (not in drawer)</dt><dd class="text-right tabular-nums text-[#8A6E64]">{{ peso(session.totals.ewallet_sales) }}</dd>
          </dl>
          <div class="grid grid-cols-2 gap-2">
            <button type="button" class="key h-12 rounded-xl border border-[#E2D5C8] bg-white text-sm font-semibold text-[#2d201b] flex items-center justify-center gap-2" @click="startMovement('cash_in')">
              <Icon name="heroicons:plus-circle" class="w-5 h-5 text-emerald-700" /> Add cash
            </button>
            <button type="button" class="key h-12 rounded-xl border border-[#E2D5C8] bg-white text-sm font-semibold text-[#2d201b] flex items-center justify-center gap-2" @click="startMovement('cash_out')">
              <Icon name="heroicons:minus-circle" class="w-5 h-5 text-red-700" /> Take cash out
            </button>
          </div>
          <div class="grid gap-2" :class="drawer.count_on_handover ? 'grid-cols-2' : 'grid-cols-1'">
            <button
              v-if="drawer.count_on_handover"
              type="button"
              class="h-14 rounded-xl border border-[#7B5A50] bg-white text-[#7B5A50] font-semibold text-sm hover:bg-[#F3EBE2]"
              @click="startCount('handover')"
            >End my shift</button>
            <button type="button" class="h-14 rounded-xl bg-[#7B5A50] hover:bg-[#65463D] text-white font-semibold text-base" @click="startCount('end_of_day')">
              Count and close drawer
            </button>
          </div>
          <p v-if="drawer.count_on_handover" class="text-xs text-[#6B5048]">
            End my shift counts the drawer so the next cashier starts from what you counted.
          </p>
        </section>

        <!-- ── CASH IN / OUT ── -->
        <form v-else-if="step === 'movement'" class="flex flex-col gap-4" @submit.prevent="submitMovement()">
          <div class="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Cash in or out">
            <button
              v-for="t in (['cash_in', 'cash_out'] as const)"
              :key="t"
              type="button"
              role="radio"
              :aria-checked="movementType === t"
              class="h-12 rounded-xl border text-sm font-semibold transition-colors"
              :class="movementType === t ? 'border-[#7B5A50] bg-white shadow-[inset_0_0_0_1px_#7B5A50] text-[#2d201b]' : 'border-[#E2D5C8] bg-white/60 text-[#6B5048] hover:bg-white'"
              @click="movementType = t; movementReason = ''"
            >{{ t === 'cash_in' ? 'Add cash' : 'Take cash out' }}</button>
          </div>
          <div>
            <label for="movement-amount" class="block text-sm font-semibold text-[#2d201b] mb-1.5">Amount</label>
            <div class="relative">
              <span class="absolute left-4 top-1/2 -translate-y-1/2 text-xl font-semibold text-[#8A6E64]">₱</span>
              <input id="movement-amount" v-model="movementAmount" type="number" inputmode="decimal" min="0" step="0.01" autofocus
                class="w-full h-14 pl-10 pr-4 rounded-xl border border-[#E2D5C8] text-2xl font-semibold tabular-nums focus:outline-none focus:border-[#7B5A50] focus:ring-1 focus:ring-[#7B5A50]" placeholder="0.00" />
            </div>
          </div>
          <div>
            <label for="movement-reason" class="block text-sm font-semibold text-[#2d201b] mb-1.5">Reason</label>
            <div class="flex flex-wrap gap-2 mb-2">
              <button v-for="c in reasonChips" :key="c" type="button"
                class="h-9 px-3 rounded-full border text-xs font-semibold transition-colors"
                :class="movementReason === c ? 'border-[#7B5A50] bg-[#F3EBE2] text-[#2d201b]' : 'border-[#E2D5C8] bg-white text-[#6B5048] hover:bg-[#FBF7F2]'"
                @click="movementReason = c">{{ c }}</button>
            </div>
            <input id="movement-reason" v-model="movementReason" type="text" maxlength="255"
              class="w-full h-12 px-4 rounded-xl border border-[#E2D5C8] text-sm focus:outline-none focus:border-[#7B5A50] focus:ring-1 focus:ring-[#7B5A50]" placeholder="What is it for?" />
          </div>
          <p v-if="error" role="alert" class="text-sm font-semibold text-red-800">{{ error }}</p>
          <div class="grid grid-cols-[auto_1fr] gap-2">
            <button type="button" :disabled="busy" class="h-14 px-4 rounded-xl border border-[#D6C5B8] bg-white text-sm font-semibold text-[#2d201b] hover:bg-[#F3EBE2]" @click="step = 'manage'; error = ''">Back</button>
            <button type="submit" :disabled="busy" class="h-14 rounded-xl bg-[#7B5A50] hover:bg-[#65463D] text-white font-semibold flex items-center justify-center gap-2 disabled:opacity-60">
              <Icon v-if="busy" name="heroicons:arrow-path" class="w-5 h-5 animate-spin" />
              {{ movementType === 'cash_out' ? 'Next: manager approval' : 'Add cash' }}
            </button>
          </div>
        </form>

        <section v-else-if="step === 'movement-approve'" class="flex flex-col">
          <div class="mb-4 rounded-xl border border-[#EADFD3] bg-[#FBF7F2] px-4 py-3">
            <p class="font-display text-2xl font-semibold tabular-nums text-red-800">-{{ peso(Number(movementAmount)) }}</p>
            <p class="text-sm text-[#6B5048]">{{ movementReason }}</p>
          </div>
          <PosManagerApproval
            :confirm-label="`Approve taking out ${peso(Number(movementAmount))}`"
            :busy="busy"
            :error="approvalError"
            :attempts-left="attemptsLeft"
            :reject-key="rejectKey"
            @submit="(uuid, pin) => submitMovement(uuid, pin)"
            @cancel="step = 'movement'"
          />
        </section>

        <!-- ── WHO IS COUNTING (after hours) ── -->
        <form v-else-if="step === 'who'" class="flex flex-col gap-4" @submit.prevent="confirmCounter">
          <p v-if="!drawer.counters.length" class="text-sm text-[#6B5048]">No one at this branch has a PIN that can count the drawer.</p>
          <fieldset v-else>
            <legend class="text-sm font-semibold text-[#2d201b] mb-2">Who is counting?</legend>
            <div class="flex flex-wrap gap-2 max-h-48 overflow-y-auto">
              <label
                v-for="c in drawer.counters"
                :key="c.uuid"
                class="choice flex-1 basis-[9.5rem] min-h-14 flex flex-col justify-center px-3.5 py-2 rounded-xl border cursor-pointer transition-colors"
                :class="counterUuid === c.uuid ? 'border-[#7B5A50] bg-white shadow-[inset_0_0_0_1px_#7B5A50]' : 'border-[#E2D5C8] bg-white/60 hover:bg-white'"
              >
                <input v-model="counterUuid" type="radio" name="counter" :value="c.uuid" class="sr-only" @change="counterPin = ''" />
                <span class="text-sm font-semibold text-[#2d201b] truncate">{{ c.firstname }} {{ c.lastname }}</span>
                <span class="text-xs text-[#6B5048]">{{ c.role }}</span>
              </label>
            </div>
          </fieldset>
          <div v-if="counter">
            <label for="counter-pin" class="block text-sm font-semibold text-[#2d201b] mb-1.5">{{ counter.firstname }}'s PIN</label>
            <input id="counter-pin" v-model="counterPin" type="password" inputmode="numeric" autocomplete="off" maxlength="6" pattern="[0-9]*"
              class="w-full h-14 px-4 rounded-xl border border-[#E2D5C8] text-2xl tracking-[0.5em] text-center focus:outline-none focus:border-[#7B5A50] focus:ring-1 focus:ring-[#7B5A50]"
              @input="counterPin = counterPin.replace(/\D/g, '')" />
          </div>
          <p v-if="error" role="alert" class="text-sm font-semibold text-red-800">{{ error }}</p>
          <button type="submit" class="h-14 rounded-xl bg-[#7B5A50] hover:bg-[#65463D] text-white font-semibold">Next: count</button>
        </form>

        <!-- ── COUNT ── -->
        <form v-else-if="step === 'count'" class="flex flex-col gap-4" @submit.prevent="submitCount()">
          <p v-if="mode === 'after-hours' && counter" class="text-sm text-[#6B5048]">Counting: <span class="font-semibold text-[#2d201b]">{{ counter.firstname }} {{ counter.lastname }}</span></p>
          <div class="grid grid-cols-2 gap-2" role="radiogroup" aria-label="How to count">
            <button
              v-for="opt in ([['pieces', 'By bills and coins'], ['total', 'Enter the total']] as const)"
              :key="opt[0]"
              type="button"
              role="radio"
              :aria-checked="countBy === opt[0]"
              class="h-11 rounded-xl border text-sm font-semibold transition-colors"
              :class="countBy === opt[0] ? 'border-[#7B5A50] bg-white shadow-[inset_0_0_0_1px_#7B5A50] text-[#2d201b]' : 'border-[#E2D5C8] bg-white/60 text-[#6B5048] hover:bg-white'"
              @click="countBy = opt[0]"
            >{{ opt[1] }}</button>
          </div>

          <div v-if="countBy === 'pieces'" class="grid grid-cols-2 gap-x-4 gap-y-2">
            <label v-for="d in DENOMINATIONS" :key="d.value" class="flex items-center gap-2">
              <span class="w-16 shrink-0 text-sm font-semibold tabular-nums text-[#2d201b]">{{ denomLabel(d.value) }}</span>
              <span class="text-[#8A6E64] text-sm">x</span>
              <input
                v-model="pieces[String(d.value)]"
                type="number"
                inputmode="numeric"
                min="0"
                step="1"
                :aria-label="`Number of ${denomLabel(d.value)} ${d.kind}s`"
                class="w-full h-11 px-3 rounded-lg border border-[#E2D5C8] text-base tabular-nums text-right focus:outline-none focus:border-[#7B5A50] focus:ring-1 focus:ring-[#7B5A50]"
                placeholder="0"
              />
            </label>
          </div>
          <div v-else>
            <label for="count-total" class="block text-sm font-semibold text-[#2d201b] mb-1.5">Closing balance (total counted)</label>
            <div class="relative">
              <span class="absolute left-4 top-1/2 -translate-y-1/2 text-xl font-semibold text-[#8A6E64]">₱</span>
              <input id="count-total" v-model="totalInput" type="number" inputmode="decimal" min="0" step="0.01"
                class="w-full h-14 pl-10 pr-4 rounded-xl border border-[#E2D5C8] text-2xl font-semibold tabular-nums focus:outline-none focus:border-[#7B5A50] focus:ring-1 focus:ring-[#7B5A50]" placeholder="0.00" />
            </div>
          </div>

          <div class="flex items-baseline justify-between rounded-xl border border-[#EADFD3] bg-[#FBF7F2] px-4 py-3">
            <span class="text-sm font-semibold text-[#6B5048]">Closing balance</span>
            <span class="font-display text-2xl font-semibold tabular-nums text-[#2d201b]">{{ peso(countedCash) }}</span>
          </div>

          <div>
            <label for="count-note" class="block text-sm font-semibold text-[#2d201b] mb-1.5">Note <span class="font-normal text-[#8A6E64]">(optional)</span></label>
            <input id="count-note" v-model="countNote" type="text" maxlength="255"
              class="w-full h-12 px-4 rounded-xl border border-[#E2D5C8] text-sm focus:outline-none focus:border-[#7B5A50] focus:ring-1 focus:ring-[#7B5A50]" placeholder="Anything the manager should know" />
          </div>

          <p v-if="error" role="alert" class="text-sm font-semibold text-red-800">{{ error }}</p>
          <div class="grid gap-2" :class="(mode === 'manage' || mode === 'after-hours' || (required && mode === 'takeover')) ? 'grid-cols-[auto_1fr]' : 'grid-cols-1'">
            <button v-if="mode === 'manage'" type="button" :disabled="busy" class="h-14 px-4 rounded-xl border border-[#D6C5B8] bg-white text-sm font-semibold text-[#2d201b] hover:bg-[#F3EBE2]" @click="step = 'manage'; error = ''">Back</button>
            <button v-else-if="mode === 'after-hours'" type="button" :disabled="busy" class="h-14 px-4 rounded-xl border border-[#D6C5B8] bg-white text-sm font-semibold text-[#2d201b] hover:bg-[#F3EBE2]" @click="step = 'who'; error = ''">Back</button>
            <button v-else-if="required && mode === 'takeover'" type="button" :disabled="busy" class="h-14 px-4 rounded-xl border border-[#D6C5B8] bg-white text-sm font-semibold text-[#2d201b] hover:bg-[#F3EBE2]" @click="emit('lock')">Lock register</button>
            <button type="submit" :disabled="busy" class="h-14 rounded-xl bg-[#7B5A50] hover:bg-[#65463D] text-white font-semibold text-base flex items-center justify-center gap-2 disabled:opacity-60">
              <Icon v-if="busy" name="heroicons:arrow-path" class="w-5 h-5 animate-spin" />
              {{ mode === 'takeover' ? 'Save count and take over' : closeReason === 'handover' ? 'Save count and end shift' : 'Save count and close' }}
            </button>
          </div>
        </form>

        <section v-else-if="step === 'count-approve' && varianceInfo" class="flex flex-col">
          <div class="mb-4 rounded-xl border px-4 py-3" :class="varianceTone(varianceInfo.variance)">
            <p class="font-display text-2xl font-semibold tabular-nums">{{ varianceText(varianceInfo.variance) }}</p>
            <p class="text-sm">You counted {{ peso(countedCash) }}. Differences over {{ peso(varianceInfo.limit) }} need a manager. Count again if you think you made a mistake.</p>
          </div>
          <PosManagerApproval
            confirm-label="Approve the count"
            :busy="busy"
            :error="approvalError"
            :attempts-left="attemptsLeft"
            :reject-key="rejectKey"
            @submit="(uuid, pin) => submitCount(uuid, pin)"
            @cancel="step = 'count'"
          />
        </section>

        <!-- ── REPORT ── -->
        <section v-else-if="step === 'report' && report" class="flex flex-col gap-4">
          <div class="rounded-2xl border px-5 py-4" :class="varianceTone(report.variance)">
            <p class="text-xs font-bold uppercase tracking-wider opacity-80">Difference</p>
            <p class="mt-1 font-display text-3xl font-semibold tabular-nums">{{ varianceText(report.variance) }}</p>
          </div>
          <dl class="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 text-sm">
            <dt class="text-[#6B5048]">Opening balance</dt><dd class="text-right tabular-nums">{{ peso(report.opening_float) }}</dd>
            <dt class="text-[#6B5048]">Cash sales ({{ report.totals.cash_sales_count }})</dt><dd class="text-right tabular-nums">+{{ peso(report.totals.cash_sales) }}</dd>
            <dt class="text-[#6B5048]">Cash in</dt><dd class="text-right tabular-nums">+{{ peso(report.totals.cash_in) }}</dd>
            <dt class="text-[#6B5048]">Cash out</dt><dd class="text-right tabular-nums">-{{ peso(report.totals.cash_out) }}</dd>
            <dt class="text-[#6B5048]">Refunds and voids</dt><dd class="text-right tabular-nums">-{{ peso(report.totals.refunds) }}</dd>
            <dt class="col-span-2 my-1 border-t border-dashed border-[#E2D5C8]" />
            <dt class="font-semibold">Expected closing</dt><dd class="text-right tabular-nums font-semibold">{{ peso(report.expected_cash) }}</dd>
            <dt class="font-semibold">Closing balance</dt><dd class="text-right tabular-nums font-semibold">{{ peso(report.counted_cash) }}</dd>
          </dl>
          <p v-if="report.approved_by" class="text-xs text-[#6B5048]">Approved by {{ report.approved_by }}</p>
          <p v-if="mode === 'takeover'" class="text-sm text-emerald-800 font-medium">The drawer is yours now, starting at {{ peso(report.counted_cash) }}.</p>
          <div class="grid grid-cols-[auto_1fr] gap-2">
            <button type="button" class="h-14 px-4 rounded-xl border border-[#D6C5B8] bg-white text-sm font-semibold text-[#2d201b] hover:bg-[#F3EBE2] flex items-center gap-2" @click="printReport">
              <Icon name="heroicons:printer" class="w-5 h-5" /> Print
            </button>
            <button type="button" class="h-14 rounded-xl bg-[#7B5A50] hover:bg-[#65463D] text-white font-semibold" @click="emit('close')">Done</button>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.drawer-backdrop { animation: drawer-fade 180ms ease-out; }
.drawer-sheet {
  box-shadow: 0 24px 60px -12px rgb(45 32 27 / 0.35), 0 4px 12px -4px rgb(45 32 27 / 0.12);
  animation: drawer-rise 260ms cubic-bezier(0.16, 1, 0.3, 1);
}
@keyframes drawer-fade { from { opacity: 0; } }
@keyframes drawer-rise { from { transform: translateY(12px) scale(0.985); opacity: 0; } }

.key {
  user-select: none;
  -webkit-tap-highlight-color: transparent;
  transition: background-color 120ms, transform 80ms;
}
.key:not(:disabled):hover { background-color: #F3EBE2; }
.key:not(:disabled):active { background-color: #EADFD3; transform: scale(0.96); }

button:focus-visible,
input:focus-visible,
.choice:has(input:focus-visible) { outline: 2px solid #7B5A50; outline-offset: 2px; }

.drawer-scroll { scrollbar-width: thin; scrollbar-color: #D6C5B8 transparent; }

@media (prefers-reduced-motion: reduce) {
  .drawer-backdrop, .drawer-sheet { animation: none; }
  .key:not(:disabled):active { transform: none; }
}
</style>
