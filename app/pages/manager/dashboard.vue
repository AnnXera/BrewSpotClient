<!-- app/pages/manager/dashboard.vue -->
<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { DashboardRange } from '~/services/OwnerProfileService'
import type { ManagedBranchInfo, ManagerDashboardStats } from '~/services/ManagerDashboardService'
import { formatSpan } from '~/utils/dashboardFormat'
import type { PlanLock } from '~/utils/planLock'
import MissionProgressCard from '~/components/dashboard/MissionProgressCard.vue'
import ManagerTotals from '~/components/manager/ManagerTotals.vue'
import ManagerIncomeChart from '~/components/manager/ManagerIncomeChart.vue'
import ManagerReservationsCard from '~/components/manager/ManagerReservationsCard.vue'
import ManagerEmployeesCard from '~/components/manager/ManagerEmployeesCard.vue'
import TransactionLog, { type TransactionLogSource } from '~/components/analytics/TransactionLog.vue'
import ManagerTrendingItems from '~/components/manager/ManagerTrendingItems.vue'
import ManagerTopCategories from '~/components/manager/ManagerTopCategories.vue'
import ManagerPeakHours from '~/components/manager/ManagerPeakHours.vue'
import OwnerCashDrawers from '~/components/dashboard/OwnerCashDrawers.vue'

definePageMeta({
  role: 'Manager',
})

const links = MANAGER_NAV_LINKS

const service = useManagerDashboardService()
// Cards for features the cafe's plan lacks (or after it expires) show a locked card instead.
const { refresh: refreshPlanAccess, lockFor } = usePlanAccess()
const route = useRoute()
const router = useRouter()

const ranges: DashboardRange[] = ['daily', 'weekly', 'monthly']
const initialRange = ranges.find(r => r === route.query.range) ?? 'daily'

const range = ref<DashboardRange>(initialRange)
const branches = ref<ManagedBranchInfo[]>([])
const branchUuid = ref<string>('')
const { isOpenNow, loadOperatingHours } = useOperatingHours()
const stats = ref<ManagerDashboardStats | null>(null)
const loading = ref(true)
const refreshing = ref(false)
const error = ref('')
// Without a running subscription (expired or never subscribed) the whole dashboard is replaced.
const dashboardLock = ref<PlanLock | null>(null)

function lockFromError(err: any): PlanLock | null {
  const lock = planLockFromError(err)
  return lock ? { ...lock, featureName: 'the dashboard' } : null
}

// Initialize scroll reveal observer that only activates when scrolling into view
useScrollReveal(stats)

// Transaction log: the owner dashboard's log, scoped to this branch
const transactionLog = ref<InstanceType<typeof TransactionLog> | null>(null)

const logSource: TransactionLogSource = {
  list: (filters, query) => service.getTransactionLog(branchUuid.value, filters, query),
  receipt: uuid => service.getTransactionLogReceipt(branchUuid.value, uuid),
}

function refreshAll() {
  loadStats()
  refreshPlanAccess()
  transactionLog.value?.refresh()
}
// The cash card refreshes on its own; the header's button reloads it too.
const cashCard = ref<{ load: () => Promise<void> } | null>(null)
function refreshFromHeader() {
  refreshAll()
  cashCard.value?.load()
}

let requestId = 0

async function loadStats() {
  if (!branchUuid.value) return

  const id = ++requestId
  if (stats.value) refreshing.value = true
  error.value = ''

  try {
    const res = await service.getDashboardStats(branchUuid.value, range.value)

    if (id !== requestId) return
    dashboardLock.value = null
    if (res?.success) {
      stats.value = res
    } else {
      error.value = 'The branch figures could not be loaded.'
    }
  } catch (err: any) {
    if (id !== requestId) return
    dashboardLock.value = lockFromError(err)
    if (dashboardLock.value) return
    console.warn('Manager dashboard fetch error:', err)
    error.value = err?.data?.message || 'The dashboard figures could not be loaded. Please check your connection.'
  } finally {
    if (id === requestId) {
      loading.value = false
      refreshing.value = false
    }
  }
}

async function init() {
  loading.value = true
  error.value = ''
  try {
    const res = await service.managedBranches()
    branches.value = res.branches || []
    if (!branches.value.length) {
      error.value = 'You are not currently assigned to any cafe branch. Please contact an owner.'
      loading.value = false
      return
    }

    // A manager runs exactly one branch.
    branchUuid.value = branches.value[0]!.uuid

    // "Open now" in the header needs the cafe's hours (read through the branch).
    loadOperatingHours(true, branchUuid.value).catch(e => console.warn('Could not load operating hours:', e))

    await loadStats()
  } catch (err: any) {
    console.warn('Failed to load manager branches:', err)
    error.value = 'Failed to load assigned branches.'
    loading.value = false
  }
}

watch(range, (val) => {
  router.replace({ query: { ...route.query, range: val === 'daily' ? undefined : val } })
  loadStats()
})

onMounted(() => {
  init()
  refreshPlanAccess()
})
useAutoRefresh(refreshAll)

// The dashboard period runs to the end of the week/month, but the log rejects
// future dates (to <= today), so it stops at today.
const logFilters = computed(() => {
  if (!stats.value) return null
  const now = new Date()
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  const { from, to } = stats.value.period
  return { from, to: to > today ? today : to }
})

const span = computed(() => (stats.value ? formatSpan(stats.value.period.from, stats.value.period.to) : ''))
const updatedAt = computed(() =>
  stats.value ? new Date(stats.value.generated_at).toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit' }) : ''
)

const currentBranchName = computed(() => {
  return stats.value?.branch?.name || branches.value.find(b => b.uuid === branchUuid.value)?.branch_name || 'Assigned Branch'
})

const currentBranchAddress = computed(() => {
  return stats.value?.branch?.address || branches.value.find(b => b.uuid === branchUuid.value)?.address || ''
})

// Title is the branch name; "Cafe — Branch" style names keep only the first part.
const headerTitle = computed(() => {
  const raw = currentBranchName.value || 'Assigned Branch'
  const delimiter = raw.includes(' — ') ? ' — ' : raw.includes(' - ') ? ' - ' : null
  return (delimiter && raw.split(delimiter)[0]?.trim()) || raw
})

</script>

<template>
  <div class="dashboard flex min-h-screen flex-col bg-[#FDF3E7] md:flex-row">
    <NavBar :links="links" />

    <main class="flex-1 overflow-x-hidden px-4 py-6 sm:px-6 md:px-10 md:py-10 xl:px-12">
      <div class="mx-auto max-w-[1360px] space-y-6">
        
        <!-- Header: Clean layout (Greeting/Animated Date & Status, Title, Refresh) -->
        <DashboardHeader
          :title="headerTitle"
          :is-open="isOpenNow"
          :updated-at="updatedAt"
          :loading="loading"
          :refreshing="refreshing"
          @refresh="refreshFromHeader"
        />

        <!-- Setup Missions / User Tasks Progress Bar -->
        <MissionProgressCard />

        <!-- Error Alert -->
        <div
          v-if="error"
          role="alert"
          class="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#F1C9C2] bg-[#FDF0EE] px-5 py-4"
        >
          <p class="flex items-center gap-2 text-sm font-medium text-[#8E2F25]">
            <Icon name="heroicons:exclamation-triangle-20-solid" class="h-5 w-5 shrink-0" />
            {{ error }}
          </p>
          <button
            type="button"
            class="rounded-lg bg-[#8E2F25] px-3.5 py-1.5 text-[13px] font-semibold text-white hover:bg-[#74261E] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8E2F25] focus-visible:ring-offset-2"
            @click="init"
          >
            Try again
          </button>
        </div>

        <SubscriptionLockedState
          v-if="dashboardLock"
          :lock="dashboardLock"
          audience="staff"
        />

        <!-- Dashboard Content with Scroll Reveal (Only animates when scrolling into view, not on refresh) -->
        <template v-else-if="stats || !error">
          <div
            class="space-y-6 transition-opacity duration-200"
            :class="{ 'opacity-65 pointer-events-none': refreshing }"
          >
            <!-- 1. Top Totals Banner (Income, Orders, Reservations, Staff Coverage) -->
            <div class="scroll-reveal">
              <ManagerTotals
                :totals="stats?.totals ?? null"
                :branch-name="currentBranchName"
                :loading="loading"
              />
            </div>

            <!-- 2. Revenue Chart (full width) -->
            <div class="scroll-reveal relative z-20">
              <ManagerIncomeChart
                v-model:range="range"
                :branch-uuid="branchUuid"
                :period="stats?.period ?? null"
                :series="stats?.series ?? []"
                :loading="loading"
                :refreshing="refreshing"
              />
            </div>

            <!-- Cash in this branch's drawers -->
            <div v-if="branchUuid" class="scroll-reveal">
              <OwnerCashDrawers ref="cashCard" :branch-uuid="branchUuid" scope="manager" />
            </div>

            <!-- Top Selling Items & Categories, side by side under the chart -->
            <div class="scroll-reveal grid grid-cols-1 gap-6 lg:grid-cols-2">
              <ManagerTrendingItems
                :items="stats?.trending_items ?? []"
                :loading="loading"
              />
              <ManagerTopCategories
                :categories="stats?.top_categories ?? []"
                :span="span"
                :loading="loading"
              />
            </div>

            <!-- Peak Hours: weekday x hour heatmap, last 4 weeks -->
            <div class="scroll-reveal">
              <ManagerPeakHours
                :peak="stats?.peak_hours ?? null"
                :loading="loading"
              />
            </div>

            <!-- 3. Key Manager Details: Reservations + Employees Side-by-Side -->
            <div class="scroll-reveal grid grid-cols-1 gap-6 lg:grid-cols-2">
              <!-- Table Reservations Card -->
              <SubscriptionLockedState
                v-if="lockFor('reservations')"
                :lock="lockFor('reservations')!"
                audience="staff"
                compact
                class="flex h-full flex-col items-center justify-center"
              />
              <ManagerReservationsCard
                v-else
                :reservations="stats?.reservations ?? null"
                :loading="loading"
              />

              <!-- Branch Team & Coverage Card -->
              <SubscriptionLockedState
                v-if="lockFor('staff_management')"
                :lock="lockFor('staff_management')!"
                audience="staff"
                compact
                class="flex h-full flex-col items-center justify-center"
              />
              <ManagerEmployeesCard
                v-else
                :employees="stats?.employees ?? null"
                :loading="loading"
              />
            </div>

            <!-- 4. Transaction Log (same as the owner dashboard, this branch only) -->
            <div v-if="branchUuid && logFilters" class="scroll-reveal" data-walkthrough="feat-transactions">
              <TransactionLog
                ref="transactionLog"
                :filters="logFilters"
                :source="logSource"
                :note="`Every sale for ${span}, with who handled it. Refunds and voids stay listed with who approved them.`"
              />
            </div>
          </div>
        </template>

      </div>
    </main>
  </div>
</template>

<style>
.dashboard ::selection {
  background: #EEDFC4;
  color: #3B1F0E;
}

.skeleton {
  background: linear-gradient(90deg, #F6ECDD, #FBF4EA, #F6ECDD);
  background-size: 200% 100%;
  animation: shimmer 1.4s ease-in-out infinite;
}

@keyframes shimmer {
  from { background-position: 100% 0; }
  to { background-position: -100% 0; }
}

/* Scroll reveal: Elements start slightly offset and fade/translate in when scrolled into view */
.scroll-reveal {
  opacity: 0;
  transform: translateY(22px);
  transition: opacity 800ms cubic-bezier(0.16, 1, 0.3, 1), transform 800ms cubic-bezier(0.16, 1, 0.3, 1);
  will-change: transform, opacity;
}

.scroll-reveal.is-visible {
  opacity: 1;
  transform: translateY(0);
}

@media (prefers-reduced-motion: reduce) {
  .skeleton, .scroll-reveal {
    animation: none !important;
    opacity: 1 !important;
    transform: none !important;
    transition: none !important;
  }
}
</style>
