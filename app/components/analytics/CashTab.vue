<script setup lang="ts">
import { computed, ref, toRef } from 'vue'
import AnalyticsPanel from './AnalyticsPanel.vue'
import AnalyticsBarChart, { type BarPoint } from './AnalyticsBarChart.vue'
import AnalyticsStatus from './AnalyticsStatus.vue'
import type { AnalyticsCash, AnalyticsFilters } from '~/services/OwnerAnalyticsService'
import type { ExcelReport, ExcelSheet } from '~/composables/useExcelExport'
import { formatCount, formatDay, formatPesoCents, formatPesoCompact, formatSpan } from '~/utils/dashboardFormat'

// Cash drawers over the picked range: cash taken in, taken out, refunded, and how the counts came out.
const props = defineProps<{ filters: AnalyticsFilters }>()

const service = useOwnerAnalyticsService()
const { data, loading, refreshing, error, lock, reload } = useAnalyticsTab(toRef(props, 'filters'), f => service.getCash(f))

const span = computed(() => (data.value ? formatSpan(data.value.filters.from, data.value.filters.to) : ''))
const scope = computed(() => data.value?.filters.branch?.name ?? 'All branches')

const outPoints = computed<BarPoint[]>(() => (data.value?.days ?? []).map(d => ({
  key: d.date,
  label: formatDay(d.date),
  title: formatDay(d.date, { weekday: 'short', month: 'short', day: 'numeric' }),
  value: d.cash_out,
  detail: d.difference ? `Counts ${differenceText(d.difference).toLowerCase()}` : undefined,
})))
const anyCashOut = computed(() => (data.value?.days ?? []).some(d => d.cash_out > 0))

function differenceText(net: number) {
  const n = Math.round(net * 100) / 100
  if (n === 0) return 'Exact'
  return `${n < 0 ? 'Short' : 'Over'} ${formatPesoCents(Math.abs(n))}`
}
function differenceTone(net: number) {
  if (Math.abs(net) < 0.005) return 'text-[#2F5D2A]'
  return net < 0 ? 'text-[#A2352A]' : 'text-[#8A5A12]'
}
function differenceChip(net: number) {
  if (Math.abs(net) < 0.005) return 'bg-[#E7F1E4] text-[#2F5D2A]'
  return net < 0 ? 'bg-[#F8E1DD] text-[#A2352A]' : 'bg-[#FBEBD3] text-[#8A5A12]'
}
function when(iso: string | null) {
  if (!iso) return ''
  const d = new Date(iso)
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`
}
const reasonLabel = (r: string | null) => (r === 'handover' ? 'Shift change' : r === 'end_of_day' ? 'End of day' : '')

// The logs show the latest ten until asked for more.
const LIMIT = 10
const allCounts = ref(false)
const allOuts = ref(false)
const counts = computed(() => (data.value?.counts ?? []).slice(0, allCounts.value ? undefined : LIMIT))
const cashOuts = computed(() => (data.value?.cash_outs ?? []).slice(0, allOuts.value ? undefined : LIMIT))

// ── Excel export, called from the page's Export button ──
function excelReport(): Omit<ExcelReport, 'cafe'> | null {
  const d = data.value
  if (!d) return null
  type BranchRow = AnalyticsCash['branches'][number] & { total?: boolean }

  const branches: ExcelSheet<BranchRow> = {
    name: 'By branch',
    columns: [
      { header: 'Branch', value: b => b.total ? 'All branches' : b.name },
      { header: 'Cash sales', value: b => b.cash_sales, format: 'peso' },
      { header: 'Cash orders', value: b => b.cash_orders, format: 'count' },
      { header: 'Cash added', value: b => b.cash_in, format: 'peso' },
      { header: 'Taken out', value: b => b.cash_out, format: 'peso' },
      { header: 'Cash refunds', value: b => b.refunds, format: 'peso' },
      { header: 'Counts', value: b => b.counts, format: 'count' },
      { header: 'Short', value: b => b.short, format: 'peso' },
      { header: 'Over', value: b => b.over, format: 'peso' },
      { header: 'Net difference', value: b => b.difference, format: 'peso' },
    ],
    rows: d.branches,
    totals: { ...d.totals, total: true, uuid: '', name: '', branch_type: '' },
  }
  const countSheet: ExcelSheet<AnalyticsCash['counts'][number]> = {
    name: 'Drawer counts',
    columns: [
      { header: 'Closed', value: c => c.closed_at ? when(c.closed_at) : null },
      { header: 'Branch', value: c => c.branch },
      { header: 'Register', value: c => c.device_name },
      { header: 'Counted by', value: c => c.closed_by },
      { header: 'Why', value: c => reasonLabel(c.close_reason) },
      { header: 'Expected closing', value: c => c.expected, format: 'peso' },
      { header: 'Closing balance', value: c => c.counted, format: 'peso' },
      { header: 'Difference', value: c => c.variance, format: 'peso' },
      { header: 'Approved by', value: c => c.approved_by },
    ],
    rows: d.counts,
  }
  const outSheet: ExcelSheet<AnalyticsCash['cash_outs'][number]> = {
    name: 'Cash taken out',
    columns: [
      { header: 'When', value: m => m.created_at ? when(m.created_at) : null },
      { header: 'Branch', value: m => m.branch },
      { header: 'Register', value: m => m.device_name },
      { header: 'Reason', value: m => m.reason },
      { header: 'Amount', value: m => m.amount, format: 'peso' },
      { header: 'By', value: m => m.staff },
      { header: 'Approved by', value: m => m.approved_by },
    ],
    rows: d.cash_outs,
  }

  return { title: 'Cash report', from: d.filters.from, to: d.filters.to, scope: scope.value, sheets: [branches, countSheet, outSheet] }
}

defineExpose({ excelReport, exportReady: computed(() => !!data.value) })

const th = 'py-3.5 px-2 whitespace-nowrap font-sans text-[11px] font-bold uppercase tracking-[0.08px] text-[#9E7060]'
</script>

<template>
  <AnalyticsStatus v-if="error && !data" :kind="error === 'locked' ? 'locked' : 'failed'" :lock="lock" @retry="reload" />

  <div v-else class="space-y-6" :class="{ 'opacity-60 transition-opacity': refreshing }">
    <!-- Totals for the range -->
    <dl class="grid grid-cols-2 gap-3 lg:grid-cols-4" :aria-label="`Cash totals, ${scope}`">
      <div class="col-span-2 rounded-[22px] bg-[#3B1F0E] px-5 py-5 text-[#FFF0D1] lg:col-span-1">
        <dt class="text-[13px] font-medium text-[#E5C9AE]">Cash taken in</dt>
        <dd class="mt-2 font-display text-[28px] font-semibold leading-none tabular-nums">
          <span v-if="loading" class="inline-block h-[0.85em] w-28 animate-pulse rounded-md bg-[#FFF0D1]/15 align-middle" />
          <template v-else>{{ formatPesoCents(data?.totals.cash_sales ?? 0) }}</template>
        </dd>
        <dd class="mt-2 min-h-[18px] text-[12px] text-[#D9BFA8]">
          <template v-if="data">{{ formatCount(data.totals.cash_orders) }} cash {{ data.totals.cash_orders === 1 ? 'sale' : 'sales' }} rung up at a drawer</template>
        </dd>
      </div>

      <div class="rounded-[22px] border border-[#EEDFC4] bg-white px-5 py-5">
        <dt class="flex items-center gap-1.5 text-[13px] font-medium text-[#8B6656]">
          <Icon name="heroicons:arrow-up-right" class="h-4 w-4 text-[#A96746]" aria-hidden="true" />Taken out
        </dt>
        <dd class="mt-2 font-display text-[22px] font-semibold leading-none tabular-nums text-[#3B1F0E]">
          <span v-if="loading" class="skeleton inline-block h-[0.85em] w-20 rounded-md align-middle" />
          <template v-else>{{ formatPesoCents(data?.totals.cash_out ?? 0) }}</template>
        </dd>
        <dd class="mt-2 text-[12px] text-[#9E7060]">
          <template v-if="data">{{ formatCount(data.cash_outs.length) }} {{ data.cash_outs.length === 1 ? 'time' : 'times' }}<template v-if="data.totals.cash_in"> · {{ formatPesoCents(data.totals.cash_in) }} added</template></template>
        </dd>
      </div>

      <div class="rounded-[22px] border border-[#EEDFC4] bg-white px-5 py-5">
        <dt class="flex items-center gap-1.5 text-[13px] font-medium text-[#8B6656]">
          <Icon name="heroicons:arrow-uturn-left" class="h-4 w-4 text-[#A96746]" aria-hidden="true" />Cash refunds
        </dt>
        <dd class="mt-2 font-display text-[22px] font-semibold leading-none tabular-nums text-[#3B1F0E]">
          <span v-if="loading" class="skeleton inline-block h-[0.85em] w-20 rounded-md align-middle" />
          <template v-else>{{ formatPesoCents(data?.totals.refunds ?? 0) }}</template>
        </dd>
        <dd class="mt-2 text-[12px] text-[#9E7060]">Refunds and voids paid in cash</dd>
      </div>

      <div class="col-span-2 rounded-[22px] border border-[#EEDFC4] bg-white px-5 py-5 lg:col-span-1">
        <dt class="flex items-center gap-1.5 text-[13px] font-medium text-[#8B6656]">
          <Icon name="heroicons:calculator" class="h-4 w-4 text-[#A96746]" aria-hidden="true" />Count difference
        </dt>
        <dd class="mt-2 font-display text-[22px] font-semibold leading-none tabular-nums" :class="data?.totals.counts ? differenceTone(data.totals.difference) : 'text-[#3B1F0E]'">
          <span v-if="loading" class="skeleton inline-block h-[0.85em] w-20 rounded-md align-middle" />
          <template v-else-if="!data?.totals.counts">No counts</template>
          <template v-else>{{ differenceText(data.totals.difference) }}</template>
        </dd>
        <dd class="mt-2 text-[12px] text-[#9E7060]">
          <template v-if="data?.totals.counts">{{ formatCount(data.totals.counts) }} {{ data.totals.counts === 1 ? 'count' : 'counts' }} · short {{ formatPesoCents(data.totals.short) }} · over {{ formatPesoCents(data.totals.over) }}</template>
          <template v-else>Shows when a drawer is counted</template>
        </dd>
      </div>
    </dl>

    <!-- Cash taken out by day -->
    <AnalyticsPanel title="Cash taken out by day" :note="data ? `${scope}, ${span}. Supplier payments, safe drops and other cash out.` : undefined">
      <span v-if="loading" class="skeleton block h-[200px] rounded-xl" />
      <AnalyticsBarChart
        v-else-if="anyCashOut"
        :points="outPoints"
        caption="Cash taken out by day"
        :height="200"
        :format-axis="formatPesoCompact"
        :format-value="formatPesoCents"
      />
      <p v-else class="rounded-2xl bg-[#FDF8F3] px-5 py-8 text-center text-[13px] text-[#8B6656]">No cash was taken out in this period.</p>
    </AnalyticsPanel>

    <!-- By branch -->
    <AnalyticsPanel title="By branch" :note="data ? `Cash through each branch's drawers, ${span}.` : undefined">
      <div v-if="loading" class="space-y-3"><span v-for="i in 3" :key="i" class="skeleton block h-11 rounded" /></div>
      <div v-else-if="data?.branches.length" class="-mx-5 overflow-x-auto sm:-mx-6">
        <table class="w-full min-w-[720px] text-[13px]">
          <thead>
            <tr class="border-y border-[#EDD8CC] bg-[#FFF8EA]">
              <th scope="col" :class="th" class="pl-5 text-left sm:pl-6">Branch</th>
              <th scope="col" :class="th" class="text-right">Cash in</th>
              <th scope="col" :class="th" class="text-right">Taken out</th>
              <th scope="col" :class="th" class="text-right">Refunds</th>
              <th scope="col" :class="th" class="text-right">Counts</th>
              <th scope="col" :class="th" class="text-right">Short</th>
              <th scope="col" :class="th" class="text-right">Over</th>
              <th scope="col" :class="th" class="pr-5 text-right sm:pr-6">Net</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="b in data.branches" :key="b.uuid" class="border-b border-[#F3E7D2] last:border-0 hover:bg-[#FDF8F3]">
              <th scope="row" class="py-3.5 pl-5 pr-2 text-left font-normal sm:pl-6">
                <NuxtLink :to="`/owner/branches/${b.uuid}`" class="rounded font-semibold text-[#3D2B24] hover:text-[#7D5A50] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7D5A50]">{{ b.name }}</NuxtLink>
                <span v-if="b.branch_type === 'main'" class="ml-1.5 rounded-full bg-[#F3E7D2] px-1.5 py-px text-[10px] font-semibold text-[#7D5A50]">Main</span>
              </th>
              <td class="px-2 py-3.5 text-right tabular-nums text-[#3D2B24]">
                <span class="block font-semibold">{{ formatPesoCents(b.cash_sales) }}</span>
                <span class="text-[11px] text-[#9E7060]">{{ formatCount(b.cash_orders) }} {{ b.cash_orders === 1 ? 'sale' : 'sales' }}</span>
              </td>
              <td class="px-2 py-3.5 text-right tabular-nums text-[#3D2B24]">{{ formatPesoCents(b.cash_out) }}</td>
              <td class="px-2 py-3.5 text-right tabular-nums text-[#3D2B24]">{{ formatPesoCents(b.refunds) }}</td>
              <td class="px-2 py-3.5 text-right tabular-nums text-[#3D2B24]">{{ formatCount(b.counts) }}</td>
              <td class="px-2 py-3.5 text-right tabular-nums" :class="b.short ? 'text-[#A2352A]' : 'text-[#B39383]'">{{ formatPesoCents(b.short) }}</td>
              <td class="px-2 py-3.5 text-right tabular-nums" :class="b.over ? 'text-[#8A5A12]' : 'text-[#B39383]'">{{ formatPesoCents(b.over) }}</td>
              <td class="py-3.5 pl-2 pr-5 text-right sm:pr-6">
                <span v-if="b.counts" class="inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-[12px] font-semibold tabular-nums" :class="differenceChip(b.difference)">{{ differenceText(b.difference) }}</span>
                <span v-else class="text-[12px] text-[#B39383]">Not counted</span>
              </td>
            </tr>
          </tbody>
          <tfoot v-if="data.branches.length > 1">
            <tr class="border-t-2 border-[#EEDFC4] font-semibold text-[#3B1F0E]">
              <th scope="row" class="py-3 pl-5 pr-2 text-left sm:pl-6">All branches</th>
              <td class="px-2 py-3 text-right tabular-nums">{{ formatPesoCents(data.totals.cash_sales) }}</td>
              <td class="px-2 py-3 text-right tabular-nums">{{ formatPesoCents(data.totals.cash_out) }}</td>
              <td class="px-2 py-3 text-right tabular-nums">{{ formatPesoCents(data.totals.refunds) }}</td>
              <td class="px-2 py-3 text-right tabular-nums">{{ formatCount(data.totals.counts) }}</td>
              <td class="px-2 py-3 text-right tabular-nums">{{ formatPesoCents(data.totals.short) }}</td>
              <td class="px-2 py-3 text-right tabular-nums">{{ formatPesoCents(data.totals.over) }}</td>
              <td class="py-3 pl-2 pr-5 text-right tabular-nums sm:pr-6" :class="differenceTone(data.totals.difference)">{{ data.totals.counts ? differenceText(data.totals.difference) : '' }}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p v-else class="rounded-2xl bg-[#FDF8F3] px-5 py-8 text-center text-[13px] text-[#8B6656]">No active branches.</p>
    </AnalyticsPanel>

    <!-- Logs -->
    <div class="grid grid-cols-1 gap-6 xl:grid-cols-2">
      <AnalyticsPanel title="Drawer counts" :note="data ? `Every count and close, newest first. Over the limit needs a manager's approval.` : undefined">
        <div v-if="loading" class="space-y-3"><span v-for="i in 3" :key="i" class="skeleton block h-12 rounded" /></div>
        <template v-else-if="data?.counts.length">
          <ul class="divide-y divide-[#F3E7D2]">
            <li v-for="c in counts" :key="c.uuid" class="flex items-start justify-between gap-3 py-3">
              <div class="min-w-0">
                <p class="truncate text-[13px] font-semibold text-[#3D2B24]">
                  {{ c.device_name || 'Register' }}<span v-if="!data.filters.branch" class="font-normal text-[#8B6656]"> · {{ c.branch }}</span>
                </p>
                <p class="mt-0.5 text-[12px] text-[#9E7060]">
                  {{ when(c.closed_at) }} · {{ c.closed_by || 'Unknown' }} · {{ reasonLabel(c.close_reason) }}
                  <template v-if="c.approved_by"> · approved by {{ c.approved_by }}</template>
                </p>
                <p class="mt-0.5 text-[12px] tabular-nums text-[#8B6656]">Expected {{ formatPesoCents(c.expected) }} · closing balance {{ formatPesoCents(c.counted) }}</p>
              </div>
              <span class="shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[12px] font-semibold tabular-nums" :class="differenceChip(c.variance)">{{ differenceText(c.variance) }}</span>
            </li>
          </ul>
          <button
            v-if="data.counts.length > LIMIT"
            type="button"
            class="mt-3 min-h-[44px] self-start rounded-lg px-2 text-[13px] font-semibold text-[#7D5A50] underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7D5A50] cursor-pointer"
            @click="allCounts = !allCounts"
          >{{ allCounts ? 'Show fewer' : `Show all ${data.counts.length}` }}</button>
        </template>
        <p v-else class="rounded-2xl bg-[#FDF8F3] px-5 py-8 text-center text-[13px] text-[#8B6656]">No drawers were counted in this period.</p>
      </AnalyticsPanel>

      <AnalyticsPanel title="Cash taken out" :note="data ? 'Each time cash left a drawer, with the reason and the manager who approved it.' : undefined">
        <div v-if="loading" class="space-y-3"><span v-for="i in 3" :key="i" class="skeleton block h-12 rounded" /></div>
        <template v-else-if="data?.cash_outs.length">
          <ul class="divide-y divide-[#F3E7D2]">
            <li v-for="m in cashOuts" :key="m.uuid" class="flex items-start justify-between gap-3 py-3">
              <div class="min-w-0">
                <p class="truncate text-[13px] font-semibold text-[#3D2B24]">{{ m.reason }}</p>
                <p class="mt-0.5 text-[12px] text-[#9E7060]">
                  {{ when(m.created_at) }} · {{ m.device_name || 'Register' }}<template v-if="!data.filters.branch">, {{ m.branch }}</template>
                </p>
                <p class="mt-0.5 text-[12px] text-[#8B6656]">
                  {{ m.staff || 'Unknown' }}<template v-if="m.approved_by"> · approved by {{ m.approved_by }}</template>
                </p>
              </div>
              <span class="shrink-0 text-[14px] font-semibold tabular-nums text-[#3B1F0E]">{{ formatPesoCents(m.amount) }}</span>
            </li>
          </ul>
          <button
            v-if="data.cash_outs.length > LIMIT"
            type="button"
            class="mt-3 min-h-[44px] self-start rounded-lg px-2 text-[13px] font-semibold text-[#7D5A50] underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7D5A50] cursor-pointer"
            @click="allOuts = !allOuts"
          >{{ allOuts ? 'Show fewer' : `Show all ${data.cash_outs.length}` }}</button>
        </template>
        <p v-else class="rounded-2xl bg-[#FDF8F3] px-5 py-8 text-center text-[13px] text-[#8B6656]">No cash was taken out in this period.</p>
      </AnalyticsPanel>
    </div>
  </div>
</template>
