<!-- app/components/pos/CashDrawersCard.vue -->
<!-- Each register's cash drawer counts for one branch: what was expected, what was counted, and the difference.
     Also holds the branch setting for counting the drawer when cashiers change. Shown under POS Registers. -->
<script setup lang="ts">
import type { PlanLock } from '~/utils/planLock'
import type { CashDrawerReport, CashDrawerSummary } from '~/services/PosService'

const props = defineProps<{
  branchUuid: string
  scope: 'owner' | 'manager'
}>()

const posService = usePosService()

const sessions = ref<CashDrawerSummary[]>([])
const page = ref(1)
const lastPage = ref(1)
const loading = ref(true)
const error = ref('')
const planLock = ref<PlanLock | null>(null)

const countOnHandover = ref(false)
const varianceLimit = ref(50)
const savingSetting = ref(false)
const settingError = ref('')

async function load(toPage = 1) {
  loading.value = true
  error.value = ''
  planLock.value = null
  try {
    const res = await posService.listCashDrawers(props.scope, props.branchUuid, { page: toPage, per_page: 10 })
    sessions.value = res.sessions ?? []
    page.value = res.meta?.current_page ?? 1
    lastPage.value = res.meta?.last_page ?? 1
    countOnHandover.value = !!res.settings?.count_on_handover
    varianceLimit.value = res.settings?.variance_limit ?? 50
  } catch (e: any) {
    planLock.value = planLockFromError(e)
    if (!planLock.value) error.value = 'The cash drawers could not be loaded.'
    sessions.value = []
  } finally {
    loading.value = false
  }
}

watch(() => props.branchUuid, () => load())
onMounted(() => load())

async function toggleHandover() {
  if (savingSetting.value) return
  const next = !countOnHandover.value
  savingSetting.value = true
  settingError.value = ''
  try {
    const res = await posService.updateCashDrawerSettings(props.scope, props.branchUuid, next)
    countOnHandover.value = !!res.settings?.count_on_handover
  } catch (e: any) {
    settingError.value = e?.data?.message || 'The setting could not be saved.'
  } finally {
    savingSetting.value = false
  }
}

// ── Details ──
const viewing = ref<CashDrawerReport | null>(null)
const viewingUuid = ref<string | null>(null)
const viewError = ref('')

async function openDetails(s: CashDrawerSummary) {
  viewingUuid.value = s.uuid
  viewing.value = null
  viewError.value = ''
  try {
    const res = await posService.getCashDrawerReport(props.scope, props.branchUuid, s.uuid)
    viewing.value = res.session
  } catch (e: any) {
    viewError.value = e?.data?.message || 'This drawer could not be loaded.'
  }
}

function closeDetails() {
  viewingUuid.value = null
  viewing.value = null
}

// ── Formatting ──
const money = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', minimumFractionDigits: 2, maximumFractionDigits: 2 })
const peso = (n: number | null | undefined) => money.format(Number(n) || 0)

function when(iso: string | null) {
  if (!iso) return ''
  const d = new Date(iso)
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  if (d.toDateString() === new Date().toDateString()) return `Today, ${time}`
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${time}`
}

function varianceLabel(v: number | null) {
  const n = Number(v) || 0
  if (n === 0) return 'Exact'
  return `${n < 0 ? 'Short' : 'Over'} ${peso(Math.abs(n))}`
}

function varianceClass(v: number | null) {
  const n = Number(v) || 0
  if (n === 0) return 'bg-emerald-100 text-emerald-800'
  return n < 0 ? 'bg-[#F3DFDC] text-[#9E4F47]' : 'bg-amber-100 text-amber-900'
}

const movementLabels = { cash_in: 'Cash in', cash_out: 'Cash out', refund: 'Refund' } as const
</script>

<template>
  <section class="bg-white border border-[#EDD8CC] rounded-2xl p-6 shadow-sm flex flex-col gap-4" aria-labelledby="cash-drawers-heading">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2 id="cash-drawers-heading" class="text-lg sm:text-xl font-bold text-[#3D2B24] flex items-center gap-2">
        <Icon name="heroicons:banknotes" class="size-6 text-[#A96746]" />
        Cash Drawers
      </h2>
      <button
        v-if="!planLock"
        type="button"
        class="size-[38px] inline-flex items-center justify-center border border-[#EDD8CC] bg-white rounded-[10px] text-[#7D5A50] hover:bg-[#FFF8EA] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7D5A50]"
        aria-label="Refresh cash drawers"
        title="Refresh"
        @click="load(page)"
      >
        <Icon name="heroicons:arrow-path-20-solid" class="size-4" :class="loading ? 'animate-spin' : ''" aria-hidden="true" />
      </button>
    </div>

    <SubscriptionLockedState
      v-if="planLock"
      :lock="planLock"
      :audience="scope === 'manager' ? 'staff' : 'owner'"
      description="Track the cash in each register's drawer."
      compact
    />

    <template v-else>
      <!-- Handover setting -->
      <div class="flex items-start justify-between gap-4 rounded-xl border border-[#EDD8CC] bg-[#FFFDF9] px-4 py-3">
        <div class="min-w-0">
          <p id="handover-setting" class="text-sm font-semibold text-[#3D2B24]">Count the drawer when cashiers change</p>
          <p class="mt-0.5 text-[13px] text-[#9E7060]">
            A cashier who signs in on a register someone else opened counts the drawer first, so each cashier has their own short or over.
            Counts off by more than {{ peso(varianceLimit) }} need a manager's PIN.
          </p>
          <p v-if="settingError" role="alert" class="mt-1 text-xs font-semibold text-[#9E4F47]">{{ settingError }}</p>
        </div>
        <button
          type="button"
          role="switch"
          :aria-checked="countOnHandover"
          aria-labelledby="handover-setting"
          :disabled="savingSetting || loading"
          class="relative mt-0.5 h-7 w-12 shrink-0 rounded-full transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7D5A50] focus-visible:ring-offset-2 disabled:opacity-60"
          :class="countOnHandover ? 'bg-[#7D5A50]' : 'bg-[#DED4CA]'"
          @click="toggleHandover"
        >
          <span class="absolute top-0.5 left-0.5 size-6 rounded-full bg-white shadow transition-transform" :class="countOnHandover ? 'translate-x-5' : ''" />
        </button>
      </div>

      <!-- Loading -->
      <div v-if="loading" class="space-y-2" aria-hidden="true">
        <span v-for="i in 3" :key="i" class="skeleton block h-12 rounded-xl" />
      </div>

      <div v-else-if="error" class="bg-red-50 text-red-800 border border-red-200 rounded-xl p-4 flex items-center gap-3">
        <Icon name="heroicons:exclamation-triangle" class="w-5 h-5 shrink-0" />
        <span class="text-sm font-medium">{{ error }}</span>
        <button class="ml-auto text-sm font-bold underline hover:text-red-900" @click="load(page)">Retry</button>
      </div>

      <p v-else-if="!sessions.length" class="text-sm text-[#9E7060]">
        No drawers yet. A cashier opens one on the register with an opening balance before the first sale.
      </p>

      <div v-else class="overflow-x-auto -mx-2">
        <table class="w-full min-w-[640px] text-left text-[13px]">
          <thead>
            <tr class="text-[11px] font-bold uppercase tracking-wider text-[#9E7060]">
              <th scope="col" class="px-2 py-2">Register</th>
              <th scope="col" class="px-2 py-2">Opened</th>
              <th scope="col" class="px-2 py-2">Closed</th>
              <th scope="col" class="px-2 py-2 text-right">Expected</th>
              <th scope="col" class="px-2 py-2 text-right">Closing</th>
              <th scope="col" class="px-2 py-2 text-right">Difference</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="s in sessions"
              :key="s.uuid"
              class="border-t border-[#EDD8CC] hover:bg-[#FFF8EA] cursor-pointer"
              tabindex="0"
              @click="openDetails(s)"
              @keydown.enter="openDetails(s)"
            >
              <td class="px-2 py-2.5 font-semibold text-[#3D2B24]">{{ s.device_name || 'Removed register' }}</td>
              <td class="px-2 py-2.5 text-[#3D2B24]">
                {{ when(s.opened_at) }}
                <span v-if="s.opened_by" class="block text-xs text-[#9E7060]">{{ s.opened_by }}</span>
              </td>
              <td class="px-2 py-2.5 text-[#3D2B24]">
                <template v-if="s.status === 'closed'">
                  {{ when(s.closed_at) }}
                  <span class="block text-xs text-[#9E7060]">{{ s.closed_by }}<template v-if="s.close_reason === 'handover'"> · handover</template></span>
                </template>
                <span v-else class="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                  <span class="size-1.5 rounded-full bg-emerald-500" aria-hidden="true" /> Open
                </span>
              </td>
              <td class="px-2 py-2.5 text-right tabular-nums">{{ peso(s.expected_cash) }}</td>
              <td class="px-2 py-2.5 text-right tabular-nums">{{ s.counted_cash !== null ? peso(s.counted_cash) : '' }}</td>
              <td class="px-2 py-2.5 text-right">
                <span v-if="s.status === 'closed'" class="inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums" :class="varianceClass(s.variance)">
                  {{ varianceLabel(s.variance) }}
                </span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-if="!loading && lastPage > 1" class="flex items-center justify-end gap-2 text-[13px]">
        <button type="button" :disabled="page <= 1" class="rounded-[10px] border border-[#EDD8CC] px-3 py-1.5 font-semibold text-[#7D5A50] hover:bg-[#FFF8EA] disabled:opacity-40" @click="load(page - 1)">Newer</button>
        <span class="text-[#9E7060] tabular-nums">Page {{ page }} of {{ lastPage }}</span>
        <button type="button" :disabled="page >= lastPage" class="rounded-[10px] border border-[#EDD8CC] px-3 py-1.5 font-semibold text-[#7D5A50] hover:bg-[#FFF8EA] disabled:opacity-40" @click="load(page + 1)">Older</button>
      </div>
    </template>

    <!-- One drawer in full -->
    <CommonDialogShell
      :open="!!viewingUuid"
      icon="heroicons:banknotes"
      :title="viewing ? `${viewing.device_name || 'Register'} drawer` : 'Cash drawer'"
      :message="viewing ? `Opened ${when(viewing.opened_at)}${viewing.opened_by ? ' by ' + viewing.opened_by : ''}` : ''"
      @close="closeDetails"
    >
      <p v-if="viewError" role="alert" class="text-sm font-semibold text-[#9E4F47]">{{ viewError }}</p>
      <div v-else-if="!viewing" class="space-y-2" aria-hidden="true">
        <span v-for="i in 4" :key="i" class="skeleton block h-4 rounded" />
      </div>
      <div v-else class="space-y-4 text-[13px] max-h-[55vh] overflow-y-auto pr-1">
        <dl class="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
          <dt class="text-[#6B5A52]">Opening balance</dt><dd class="text-right tabular-nums">{{ peso(viewing.opening_float) }}</dd>
          <dt class="text-[#6B5A52]">Cash sales ({{ viewing.totals.cash_sales_count }})</dt><dd class="text-right tabular-nums">+{{ peso(viewing.totals.cash_sales) }}</dd>
          <dt class="text-[#6B5A52]">Cash in</dt><dd class="text-right tabular-nums">+{{ peso(viewing.totals.cash_in) }}</dd>
          <dt class="text-[#6B5A52]">Cash out</dt><dd class="text-right tabular-nums">-{{ peso(viewing.totals.cash_out) }}</dd>
          <dt class="text-[#6B5A52]">Refunds and voids</dt><dd class="text-right tabular-nums">-{{ peso(viewing.totals.refunds) }}</dd>
          <dt class="col-span-2 my-1 border-t border-dashed border-[#EDD8CC]" />
          <dt class="font-semibold text-[#3D2B24]">Expected closing</dt><dd class="text-right tabular-nums font-semibold">{{ peso(viewing.expected_cash) }}</dd>
          <template v-if="viewing.status === 'closed'">
            <dt class="font-semibold text-[#3D2B24]">Closing balance</dt><dd class="text-right tabular-nums font-semibold">{{ peso(viewing.counted_cash) }}</dd>
            <dt class="font-semibold text-[#3D2B24]">Difference</dt>
            <dd class="text-right"><span class="rounded-full px-2 py-0.5 text-[11px] font-semibold" :class="varianceClass(viewing.variance)">{{ varianceLabel(viewing.variance) }}</span></dd>
          </template>
          <dt class="col-span-2 my-1 border-t border-dashed border-[#EDD8CC]" />
          <dt class="text-[#9E7060]">Card sales</dt><dd class="text-right tabular-nums text-[#9E7060]">{{ peso(viewing.totals.card_sales) }}</dd>
          <dt class="text-[#9E7060]">E-wallet sales</dt><dd class="text-right tabular-nums text-[#9E7060]">{{ peso(viewing.totals.ewallet_sales) }}</dd>
        </dl>

        <p v-if="viewing.status === 'closed'" class="text-[#6B5A52]">
          Counted {{ when(viewing.closed_at) }} by {{ viewing.closed_by || 'someone' }}<template v-if="viewing.close_reason === 'handover'"> at a handover</template>.
          <template v-if="viewing.approved_by"> Difference approved by {{ viewing.approved_by }}.</template>
        </p>
        <p v-if="viewing.close_note" class="rounded-lg bg-[#F6EBDD] px-3 py-2 text-[#3D2B24]">{{ viewing.close_note }}</p>

        <div v-if="viewing.movements.length">
          <p class="text-[11px] font-bold uppercase tracking-wider text-[#9E7060] mb-1">Cash in and out</p>
          <ul class="divide-y divide-[#EDD8CC]">
            <li v-for="m in viewing.movements" :key="m.uuid" class="py-1.5 flex items-start justify-between gap-3">
              <span class="min-w-0">
                <span class="font-semibold text-[#3D2B24]">{{ movementLabels[m.type] }}<template v-if="m.receipt_number"> #{{ m.receipt_number }}</template></span>
                <span v-if="m.reason" class="text-[#6B5A52]">: {{ m.reason }}</span>
                <span class="block text-xs text-[#9E7060]">{{ when(m.created_at) }}<template v-if="m.by"> · {{ m.by }}</template><template v-if="m.approved_by"> · approved by {{ m.approved_by }}</template></span>
              </span>
              <span class="shrink-0 tabular-nums font-semibold" :class="m.type === 'cash_in' ? 'text-emerald-800' : 'text-[#9E4F47]'">
                {{ m.type === 'cash_in' ? '+' : '-' }}{{ peso(m.amount) }}
              </span>
            </li>
          </ul>
        </div>
      </div>

      <template #actions>
        <button
          type="button"
          data-autofocus
          class="whitespace-nowrap rounded-[10px] px-4 py-[11px] text-[13px] font-semibold bg-[#7D5A50] text-white hover:bg-[#6B4C43] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7D5A50] transition-colors"
          @click="closeDetails"
        >Done</button>
      </template>
    </CommonDialogShell>
  </section>
</template>
