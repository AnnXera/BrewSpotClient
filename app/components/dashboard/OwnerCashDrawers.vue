<script setup lang="ts">
// Cash across every branch: what the open drawers should hold right now, plus today's
// cash taken out, cash refunds and count differences. Each branch links to its page,
// where the Cash Drawers card has every count in full.
import { NuxtLink } from '#components'
import type { OwnerCashSummary } from '~/services/PosService'
import type { PlanLock } from '~/utils/planLock'
import { formatCount, formatPesoCents } from '~/utils/dashboardFormat'

// With branchUuid it shows that one branch (manager dashboard); without, every branch.
const props = defineProps<{ branchUuid?: string; scope?: 'owner' | 'manager' }>()
const single = computed(() => !!props.branchUuid)

const posService = usePosService()

const summary = ref<OwnerCashSummary | null>(null)
const loading = ref(true)
const error = ref('')
const planLock = ref<PlanLock | null>(null)

async function load() {
  error.value = ''
  try {
    if (props.branchUuid === '') return
    const res = props.branchUuid
      ? await posService.getBranchCashToday(props.scope ?? 'manager', props.branchUuid)
      : await posService.getOwnerCashSummary()
    summary.value = res
    planLock.value = null
  } catch (e: any) {
    planLock.value = planLockFromError(e)
    if (!planLock.value) error.value = 'Cash figures could not be loaded.'
  } finally {
    loading.value = false
  }
}

onMounted(load)
watch(() => props.branchUuid, load)
useAutoRefresh(load)
defineExpose({ load })

const totals = computed(() => summary.value?.totals ?? null)
const branches = computed(() => summary.value?.branches ?? [])

// Over minus short: what the counts came to against what was expected.
const netDifference = computed(() => totals.value ? Math.round((totals.value.over_today - totals.value.short_today) * 100) / 100 : 0)

function differenceText(short: number, over: number) {
  const net = Math.round((over - short) * 100) / 100
  if (net === 0) return 'Exact'
  return `${net < 0 ? 'Short' : 'Over'} ${formatPesoCents(Math.abs(net))}`
}

function differenceTone(short: number, over: number) {
  const net = over - short
  if (Math.abs(net) < 0.005) return 'bg-[#E7F1E4] text-[#2F5D2A]'
  return net < 0 ? 'bg-[#F8E1DD] text-[#A2352A]' : 'bg-[#FBEBD3] text-[#8A5A12]'
}

function openedAt(iso: string | null) {
  if (!iso) return ''
  const d = new Date(iso)
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  return d.toDateString() === new Date().toDateString() ? `since ${time}` : `since ${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${time}`
}

const staleBranches = computed(() => branches.value.filter(b => b.stale_drawers > 0).map(b => b.name))
</script>

<template>
  <section class="rounded-[22px] border border-[#EEDFC4] bg-white p-5 sm:p-7 shadow-[0_1px_2px_rgba(59,31,14,0.04)]" aria-labelledby="cash-heading">
    <header class="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 id="cash-heading" class="font-display text-lg font-semibold text-[#3B1F0E]">Cash in drawers</h2>
        <p class="mt-1 text-[13px] text-[#8B6656]">{{ single ? 'Live for this branch' : 'Live across all branches' }} · cash out and counts since midnight</p>
      </div>
    </header>

    <SubscriptionLockedState
      v-if="planLock"
      class="mt-5"
      :lock="planLock"
      audience="owner"
      description="See the cash in every register's drawer."
      compact
    />

    <div v-else-if="error" role="alert" class="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#F1C9C2] bg-[#FDF0EE] px-5 py-4">
      <p class="text-sm font-medium text-[#8E2F25]">{{ error }}</p>
      <button type="button" class="rounded-lg bg-[#8E2F25] px-3.5 py-1.5 text-[13px] font-semibold text-white hover:bg-[#74261E] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8E2F25] focus-visible:ring-offset-2 cursor-pointer" @click="load">Try again</button>
    </div>

    <template v-else>
      <!-- Totals -->
      <dl class="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div class="col-span-2 lg:col-span-1 rounded-2xl bg-[#3B1F0E] px-5 py-4 text-[#FFF0D1]">
          <dt class="text-[13px] font-medium text-[#E5C9AE]">Cash on hand now</dt>
          <dd class="mt-2 font-display text-[28px] leading-none font-semibold tabular-nums">
            <span v-if="loading" class="skeleton-dark inline-block h-[0.85em] w-28 rounded-md align-middle" />
            <template v-else>{{ formatPesoCents(totals?.cash_on_hand ?? 0) }}</template>
          </dd>
          <dd class="mt-2 text-[12px] text-[#D9BFA8] min-h-[18px]">
            <template v-if="!loading && totals">
              {{ formatCount(totals.open_drawers) }} {{ totals.open_drawers === 1 ? 'drawer' : 'drawers' }} open
            </template>
          </dd>
        </div>

        <div class="rounded-2xl bg-[#FDF8F3] px-5 py-4">
          <dt class="flex items-center gap-1.5 text-[13px] font-medium text-[#8B6656]">
            <Icon name="heroicons:arrow-up-right" class="h-4 w-4 text-[#A96746]" aria-hidden="true" />
            Taken out today
          </dt>
          <dd class="mt-2 font-display text-[22px] leading-none font-semibold tabular-nums text-[#3B1F0E]">
            <span v-if="loading" class="skeleton inline-block h-[0.85em] w-20 rounded-md align-middle" />
            <template v-else>{{ formatPesoCents(totals?.cash_out_today ?? 0) }}</template>
          </dd>
          <dd class="mt-2 text-[12px] text-[#9E7060]">Supplier payments, safe drops</dd>
        </div>

        <div class="rounded-2xl bg-[#FDF8F3] px-5 py-4">
          <dt class="flex items-center gap-1.5 text-[13px] font-medium text-[#8B6656]">
            <Icon name="heroicons:arrow-uturn-left" class="h-4 w-4 text-[#A96746]" aria-hidden="true" />
            Cash refunds today
          </dt>
          <dd class="mt-2 font-display text-[22px] leading-none font-semibold tabular-nums text-[#3B1F0E]">
            <span v-if="loading" class="skeleton inline-block h-[0.85em] w-20 rounded-md align-middle" />
            <template v-else>{{ formatPesoCents(totals?.refunds_today ?? 0) }}</template>
          </dd>
          <dd class="mt-2 text-[12px] text-[#9E7060]">Refunds and voids paid in cash</dd>
        </div>

        <div class="col-span-2 lg:col-span-1 rounded-2xl bg-[#FDF8F3] px-5 py-4">
          <dt class="flex items-center gap-1.5 text-[13px] font-medium text-[#8B6656]">
            <Icon name="heroicons:calculator" class="h-4 w-4 text-[#A96746]" aria-hidden="true" />
            Count differences today
          </dt>
          <dd class="mt-2 font-display text-[22px] leading-none font-semibold tabular-nums" :class="netDifference < 0 ? 'text-[#A2352A]' : netDifference > 0 ? 'text-[#8A5A12]' : 'text-[#2F5D2A]'">
            <span v-if="loading" class="skeleton inline-block h-[0.85em] w-20 rounded-md align-middle" />
            <template v-else-if="!totals?.counts_today"><span class="text-[#3B1F0E]">No counts yet</span></template>
            <template v-else>{{ differenceText(totals.short_today, totals.over_today) }}</template>
          </dd>
          <dd class="mt-2 text-[12px] text-[#9E7060]">
            <template v-if="totals?.counts_today">
              {{ formatCount(totals.counts_today) }} {{ totals.counts_today === 1 ? 'count' : 'counts' }} · short {{ formatPesoCents(totals.short_today) }} · over {{ formatPesoCents(totals.over_today) }}
            </template>
            <template v-else>Shows when a drawer is counted</template>
          </dd>
        </div>
      </dl>

      <!-- Drawers left open from another day -->
      <p
        v-if="!loading && staleBranches.length"
        role="status"
        class="mt-4 flex items-start gap-2 rounded-xl border border-[#F0D9B5] bg-[#FBF1E1] px-4 py-3 text-[13px] text-[#7A4E12]"
      >
        <Icon name="heroicons:exclamation-triangle" class="mt-px h-4 w-4 shrink-0" aria-hidden="true" />
        <span>
          {{ totals?.stale_drawers === 1 ? 'A drawer was' : `${totals?.stale_drawers} drawers were` }} left open from an earlier day at
          <strong class="font-semibold">{{ staleBranches.join(', ') }}</strong>. Ask the cashier to count and close it.
        </span>
      </p>

      <!-- Branches -->
      <ul v-if="loading" class="mt-5 grid grid-cols-1 gap-3 lg:grid-cols-2" aria-hidden="true">
        <li v-for="i in 2" :key="i" class="rounded-2xl border border-[#F3E7D2] p-4 space-y-3">
          <span class="skeleton block h-3.5 w-1/3 rounded" />
          <span class="skeleton block h-3 w-2/3 rounded" />
        </li>
      </ul>

      <ul v-else-if="branches.length" class="mt-5 grid grid-cols-1 gap-3" :class="{ 'lg:grid-cols-2': !single }">
        <li v-for="b in branches" :key="b.uuid">
          <component
            :is="single ? 'div' : NuxtLink"
            :to="single ? undefined : `/owner/branches/${b.uuid}`"
            class="flex h-full flex-col gap-3 rounded-2xl border border-[#F3E7D2] p-4 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7D5A50]"
            :class="single ? '' : 'cursor-pointer hover:border-[#E3CDB0] hover:bg-[#FDF8F3]'"
            :aria-label="single ? undefined : `${b.name}: ${formatPesoCents(b.cash_on_hand)} cash on hand. Open branch details.`"
          >
            <div class="flex items-baseline justify-between gap-3">
              <p class="min-w-0 truncate text-[14px] font-semibold text-[#3D2B24]">
                {{ b.name }}
                <span v-if="b.branch_type === 'main'" class="ml-1 align-middle rounded-full bg-[#F3E7D2] px-1.5 py-px text-[10px] font-semibold text-[#7D5A50]">Main</span>
              </p>
              <p class="shrink-0 font-display text-[18px] font-semibold tabular-nums text-[#3B1F0E]">{{ formatPesoCents(b.cash_on_hand) }}</p>
            </div>

            <!-- Open drawers -->
            <ul v-if="b.open_drawers.length" class="space-y-1.5">
              <li v-for="d in b.open_drawers" :key="d.uuid" class="flex items-center justify-between gap-3 text-[12.5px]">
                <span class="flex min-w-0 items-center gap-2">
                  <span class="h-1.5 w-1.5 shrink-0 rounded-full" :class="d.is_today ? 'bg-[#4F9B5C]' : 'bg-[#E09A3E]'" aria-hidden="true" />
                  <span class="truncate text-[#3D2B24]">
                    <span class="font-medium">{{ d.device_name || 'Register' }}</span>
                    <span class="text-[#9E7060]"> · {{ d.opened_by || 'Unknown' }} {{ openedAt(d.opened_at) }}</span>
                  </span>
                </span>
                <span class="shrink-0 tabular-nums text-[#5E4A42]">{{ formatPesoCents(d.expected_cash) }}</span>
              </li>
            </ul>
            <p v-else class="flex items-center gap-2 text-[12.5px] text-[#9E7060]">
              <span class="h-1.5 w-1.5 rounded-full bg-[#C9B5A5]" aria-hidden="true" />
              No drawer open
            </p>

            <!-- Today -->
            <div class="mt-auto flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-dashed border-[#EEDFC4] pt-3 text-[12px] text-[#8B6656] tabular-nums">
              <span>Out {{ formatPesoCents(b.cash_out_today) }}</span>
              <span>Refunds {{ formatPesoCents(b.refunds_today) }}</span>
              <span v-if="b.counts_today" class="ml-auto rounded-full px-2 py-0.5 font-semibold" :class="differenceTone(b.short_today, b.over_today)">
                {{ differenceText(b.short_today, b.over_today) }}
              </span>
              <span v-else class="ml-auto text-[#B39383]">Not counted today</span>
            </div>
          </component>
        </li>
      </ul>

      <div v-else class="mt-6 rounded-2xl bg-[#FDF8F3] px-5 py-8 text-center">
        <Icon name="heroicons:banknotes" class="mx-auto h-7 w-7 text-[#C2A592]" />
        <p class="mt-2 font-display font-semibold text-[#3B1F0E]">No active branches</p>
        <p class="mt-1 text-[13px] text-[#8B6656]">Cash shows here once a branch is approved and a register opens its drawer.</p>
      </div>
    </template>
  </section>
</template>

<style scoped>
.skeleton {
  background: linear-gradient(90deg, #F6ECDD, #FBF4EA, #F6ECDD);
  background-size: 200% 100%;
  animation: shimmer 1.4s ease-in-out infinite;
}
.skeleton-dark {
  background: linear-gradient(90deg, rgba(255, 240, 209, 0.12), rgba(255, 240, 209, 0.22), rgba(255, 240, 209, 0.12));
  background-size: 200% 100%;
  animation: shimmer 1.4s ease-in-out infinite;
}
@keyframes shimmer {
  from { background-position: 100% 0; }
  to { background-position: -100% 0; }
}
@media (prefers-reduced-motion: reduce) {
  .skeleton, .skeleton-dark { animation: none; }
}
</style>
