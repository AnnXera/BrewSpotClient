<script setup lang="ts">
import logoIcon from '~/assets/images/logo-icon.svg'
import FloorPlanModal from '~/components/pos/FloorPlanModal.vue'
import MenuItemCard from '~/components/pos/MenuItemCard.vue'
import { formatOrderType } from '~/utils/dashboardFormat'
import type { CashDrawerState, PosHoursStatus, PosOrderType } from '~/services/PosService'
import { variantLabel, TEMPERATURE_LABELS, type Temperature } from '~/utils/variant'

// POS Register uses its own auth via pos_device_token cookie
// It does not use the standard user auth, so we don't define a 'role' requirement here.
definePageMeta({
  layout: 'blank',
})

const devicePosService = useDevicePosService()
const router = useRouter()
const posDeviceCookie = usePosDeviceToken()

const loading = ref(true)
const errorMessage = ref('')
const loadError = ref('')
const device = ref<any>(null)
const staffList = ref<any[]>([])

const selectedStaff = ref<any>(null)

// ── OPENING HOURS ──────────────────────────────────────────────────────────
// The server refuses register actions outside the cafe's hours (423) and signs the
// cashier out. Here we show a closed screen and re-check when the cafe opens or closes.
const posClosed = usePosClosed()
const recheckAt = ref<number | null>(null)

function applyHours(hours?: PosHoursStatus) {
  if (!hours) {
    posClosed.value = null
    recheckAt.value = null
    return
  }
  posClosed.value = hours.is_open ? null : { opensAt: hours.opens_at }
  const target = hours.is_open ? hours.closes_at : hours.opens_at
  const t = target ? new Date(target).getTime() : NaN
  // A second past the boundary; if this clock is ahead of the server's, retry in 30s.
  // No boundary coming up (24/7, or no hours ahead): look again in 5 minutes in case hours change.
  recheckAt.value = Number.isNaN(t) ? Date.now() + 5 * 60_000 : t > Date.now() ? t + 1000 : Date.now() + 30_000
}

const closedOpensText = computed(() => {
  const iso = posClosed.value?.opensAt
  if (!iso) return 'No opening hours are coming up. Ask the owner to check the cafe\'s operating hours.'
  const tz = 'Asia/Manila' // cafe time, as on the dashboard
  const opens = new Date(iso)
  const dayKey = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: tz })
  const now = currentTime.value
  const when = dayKey(opens) === dayKey(now)
    ? 'today'
    : dayKey(opens) === dayKey(new Date(now.getTime() + 86_400_000))
      ? 'tomorrow'
      : `on ${opens.toLocaleDateString('en-US', { timeZone: tz, weekday: 'long' })}`
  return `Opens ${when} at ${opens.toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' })}.`
})

const pinInput = ref('')
const isChangingPin = ref(false)
const newPinInput = ref('')

async function loadDeviceData() {
  // If no device token, go to setup
  if (!posDeviceCookie.value) {
    router.push('/pos/setup')
    return
  }

  loading.value = true
  loadError.value = ''
  try {
    // 1. Fetch current device info
    const devRes = await devicePosService.getCurrentDevice()
    if (devRes.success) {
      device.value = devRes.device
      applyHours(devRes.hours)

      // The cash drawer loads even when closed: an open drawer can still be counted after hours.
      await refreshDrawer()

      // Outside opening hours: show the closed screen, nothing else to load.
      if (posClosed.value) return

      // If a staff is already active, we are unlocked!
      if (device.value.active_staff) {
        selectedStaff.value = device.value.active_staff
      }
    } else {
      router.push('/pos/setup')
      return
    }

    // 2. Fetch lock screen staff
    const staffRes = await devicePosService.getLockScreenStaff()
    if (staffRes.success) {
      staffList.value = staffRes.staff
    }

    // 3. Fetch menu
    const menuRes = await devicePosService.getMenu()
    if (menuRes.success) {
      categories.value = [{ uuid: 'all', name: 'All Items' }, ...menuRes.categories]
      menuItems.value = menuRes.items
    }

    // 4. Load initial cashier shift stats
    refreshShiftStats()
  } catch (e: any) {
    // 401 Unauthorized means the token was revoked or expired
    if (e?.response?.status === 401) {
      posDeviceCookie.value = null
      router.push('/pos/setup')
    }
    // Closed mid-load (423): the closed screen explains it.
    if (posClosed.value) return
    errorMessage.value = e?.data?.message || 'Failed to load POS data'
    loadError.value = e?.data?.message || (navigator.onLine ? 'The register data could not be loaded.' : 'No internet connection.')
  } finally {
    loading.value = false
  }
}

const activePinKey = ref<string | null>(null)
let pinKeyFeedbackTimeout: any = null

function triggerPinKeyFeedback(key: string) {
  activePinKey.value = key
  if (pinKeyFeedbackTimeout) clearTimeout(pinKeyFeedbackTimeout)
  pinKeyFeedbackTimeout = setTimeout(() => {
    activePinKey.value = null
  }, 120)
}

function handleNumpad(num: string) {
  if (isChangingPin.value) {
    if (newPinInput.value.length < 6) newPinInput.value += num
  } else {
    if (pinInput.value.length < 6) {
      pinInput.value += num
      if (pinInput.value.length === 6) {
        nextTick(() => {
          submitPin()
        })
      }
    }
  }
}

function handleBackspace() {
  if (isChangingPin.value) {
    newPinInput.value = newPinInput.value.slice(0, -1)
  } else {
    pinInput.value = pinInput.value.slice(0, -1)
  }
}

function clearPin() {
  pinInput.value = ''
  newPinInput.value = ''
  errorMessage.value = ''
}

function selectStaffForUnlock(staff: any) {
  selectedStaff.value = staff
  isChangingPin.value = false
  clearPin()
}

function cancelUnlock() {
  selectedStaff.value = null
  isChangingPin.value = false
  clearPin()
}

async function submitPin() {
  if (!selectedStaff.value || loading.value) return
  
  const currentPin = isChangingPin.value ? newPinInput.value : pinInput.value
  if (!currentPin || currentPin.length === 0) return

  if (isChangingPin.value && newPinInput.value.length < 6) {
    errorMessage.value = 'New PIN must be 6 digits'
    return
  }
  
  loading.value = true
  errorMessage.value = ''
  
  try {
    if (isChangingPin.value) {
      // Submit change PIN
      const res = await devicePosService.changePinAndUnlock(selectedStaff.value.uuid, pinInput.value, newPinInput.value)
      if (res.success) {
        // Unlocked!
        device.value.active_staff = res.staff
        selectedStaff.value = res.staff
        isChangingPin.value = false
        clearPin()
        refreshDrawer()
      } else {
        errorMessage.value = res.message || 'Failed to change PIN'
      }
    } else {
      // Standard Unlock
      const res = await devicePosService.unlock(selectedStaff.value.uuid, pinInput.value)
      
      if (res.must_change_pin) {
        isChangingPin.value = true
        errorMessage.value = res.message // "This is a temporary PIN..."
      } else if (res.success) {
        // Unlocked!
        device.value.active_staff = res.staff
        selectedStaff.value = res.staff
        clearPin()
        refreshDrawer()
      } else {
        errorMessage.value = res.message || 'Incorrect PIN'
        pinInput.value = '' // Clear for retry
      }
    }
  } catch (e: any) {
    if (e?.data?.must_change_pin) {
      isChangingPin.value = true
      errorMessage.value = e.data.message
    } else {
      errorMessage.value = e?.data?.message || 'Incorrect PIN'
      pinInput.value = '' // Clear for retry
    }
  } finally {
    loading.value = false
  }
}

function handlePinKeyDown(e: KeyboardEvent) {
  // Only handle keys if we are on the PIN lock screen (staff selected and register locked)
  if (!selectedStaff.value || device.value?.active_staff) return

  // Let browser shortcuts with modifier keys (e.g. Ctrl+R, Alt+Tab, etc.) work normally
  if (e.ctrlKey || e.altKey || e.metaKey) return

  // Prevent Spacebar from activating currently focused element
  if (e.key === ' ') {
    e.preventDefault()
    return
  }

  // Handle Escape: cancel unlock and return to staff selection
  if (e.key === 'Escape') {
    e.preventDefault()
    triggerPinKeyFeedback('Escape')
    cancelUnlock()
    return
  }

  // Handle Backspace / Delete
  if (e.key === 'Backspace' || e.key === 'Delete') {
    e.preventDefault()
    if (loading.value) return
    triggerPinKeyFeedback('Backspace')
    handleBackspace()
    return
  }

  // Handle Enter (both main keyboard Enter and Numpad Enter)
  if (e.key === 'Enter') {
    e.preventDefault()
    if (loading.value) return
    triggerPinKeyFeedback('Enter')
    submitPin()
    return
  }

  // Handle Digits 0-9 (from top row numbers or numpad, even with NumLock off)
  let digit: string | null = null
  if (/^[0-9]$/.test(e.key)) {
    digit = e.key
  } else if (/^Numpad[0-9]$/.test(e.code)) {
    digit = e.code.replace('Numpad', '')
  }

  if (digit !== null) {
    e.preventDefault()
    if (loading.value) return
    triggerPinKeyFeedback(digit)
    handleNumpad(digit)
    return
  }
}

function handlePinPaste(e: ClipboardEvent) {
  if (!selectedStaff.value || device.value?.active_staff || loading.value) return
  const text = e.clipboardData?.getData('text') || ''
  const digits = text.replace(/\D/g, '')
  if (!digits) return
  e.preventDefault()
  for (const char of digits.slice(0, 6)) {
    handleNumpad(char)
  }
}

async function lockRegister() {
  loading.value = true
  try {
    await devicePosService.lock()
    device.value.active_staff = null
    selectedStaff.value = null
    drawerPanel.value = null
    drawerRequired.value = false
    clearPin()
    // Clear cart on lock
    cart.value = []
    optionsItem.value = null
    selectedCategory.value = 'all'
    selectedOrderType.value = 'dine_in'
  } catch (e) {
    console.error('Failed to lock', e)
  } finally {
    loading.value = false
  }
}

async function unregisterDevice() {
  if (!confirm('Unregister this POS device? A manager will need to set it up again before it can take orders.')) return
  
  loading.value = true
  try {
    await devicePosService.unregisterDevice()
    posDeviceCookie.value = null
    router.push('/pos/setup')
  } catch (e) {
    console.error('Failed to unregister', e)
    loading.value = false
  }
}

function onEscape(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  if (drawerPanel.value) { if (!drawerRequired.value) closeDrawerPanel() }
  else if (isReceiptModalOpen.value) closeReceipt()
  else if (optionsItem.value) closeOptions()
  else if (isPaymentModalOpen.value) closePayment()
  else if (isTransactionsModalOpen.value) isTransactionsModalOpen.value = false
  else if (isSpoilageOpen.value) isSpoilageOpen.value = false
  else if (isFloorPlanOpen.value) isFloorPlanOpen.value = false
}
onMounted(() => {
  window.addEventListener('keydown', onEscape)
  window.addEventListener('keydown', handlePinKeyDown)
  window.addEventListener('paste', handlePinPaste)
})
onUnmounted(() => {
  window.removeEventListener('keydown', onEscape)
  window.removeEventListener('keydown', handlePinKeyDown)
  window.removeEventListener('paste', handlePinPaste)
})

// -- CONNECTIVITY -----------------------------------------------------------
const isOnline = ref(true)
function syncOnline() { isOnline.value = navigator.onLine }

onMounted(() => {
  syncOnline()
  window.addEventListener('online', syncOnline)
  window.addEventListener('offline', syncOnline)
})
onUnmounted(() => {
  window.removeEventListener('online', syncOnline)
  window.removeEventListener('offline', syncOnline)
})

onMounted(() => {
  loadDeviceData()
  timer = setInterval(() => {
    currentTime.value = new Date()
    // Opening or closing time reached: ask the server (it signs the cashier out at closing).
    if (recheckAt.value && Date.now() >= recheckAt.value && !loading.value) {
      recheckAt.value = Date.now() + 30_000
      loadDeviceData()
    }
  }, 1000)
})

onUnmounted(() => {
  if (timer) clearInterval(timer)
})

// ── LIVE CLOCK ─────────────────────────────────────────────────────────────
const currentTime = ref(new Date())
let timer: any

const formattedTime = computed(() => {
  return currentTime.value.toLocaleString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: true
  })
})

const timeOnly = computed(() => {
  return currentTime.value.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
})

const dateOnly = computed(() => {
  const d = currentTime.value
  const day = String(d.getDate()).padStart(2, '0')
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const year = String(d.getFullYear()).slice(-2)
  return `${day}.${month}.${year}`
})

function getCategoryName(categoryUuid?: string) {
  if (!categoryUuid) return 'Item'
  const c = categories.value.find(cat => cat.uuid === categoryUuid)
  return c ? c.name : 'Item'
}

// ── POS REGISTER STATE & LOGIC ──────────────────────────────────────────────
const categories = ref<any[]>([])
const selectedCategory = ref('all')

const menuItems = ref<any[]>([])

const searchQuery = ref('')

const filteredItems = computed(() => {
  let items = menuItems.value
  
  if (selectedCategory.value !== 'all') {
    items = items.filter(item => item.category_uuid === selectedCategory.value)
  }
  
  if (searchQuery.value.trim() !== '') {
    const q = searchQuery.value.toLowerCase()
    items = items.filter(item => item.menu_name.toLowerCase().includes(q))
  }
  
  return items
})

// "All Items" with no search: one swipeable row per category. A chosen category or a search shows the full grid.
const isGroupedView = computed(() => selectedCategory.value === 'all' && searchQuery.value.trim() === '')

const itemsByCategory = computed(() => {
  const known = new Set(categories.value.filter(c => c.uuid !== 'all').map(c => c.uuid))
  const groups = categories.value
    .filter(c => c.uuid !== 'all')
    .map(c => ({ uuid: c.uuid as string, name: c.name as string, items: menuItems.value.filter(i => i.category_uuid === c.uuid) }))
    .filter(g => g.items.length > 0)
  const other = menuItems.value.filter(i => !known.has(i.category_uuid))
  if (other.length) groups.push({ uuid: '__other', name: 'Other', items: other })
  return groups
})

// Drag a row sideways with the mouse (touch and trackpads scroll natively).
// A drag that moves more than a few pixels does not count as a tap on a card.
const rowDrag = { el: null as HTMLElement | null, startX: 0, startLeft: 0, moved: false }

function onRowPointerDown(e: PointerEvent) {
  if (e.pointerType !== 'mouse' || e.button !== 0) return
  const el = e.currentTarget as HTMLElement
  rowDrag.el = el
  rowDrag.startX = e.clientX
  rowDrag.startLeft = el.scrollLeft
  rowDrag.moved = false
}

function onRowPointerMove(e: PointerEvent) {
  const el = rowDrag.el
  if (!el) return
  const dx = e.clientX - rowDrag.startX
  if (!rowDrag.moved && Math.abs(dx) > 5) {
    rowDrag.moved = true
    el.setPointerCapture(e.pointerId)
    el.classList.add('is-dragging')
  }
  if (rowDrag.moved) el.scrollLeft = rowDrag.startLeft - dx
}

function onRowPointerUp(e: PointerEvent) {
  const el = rowDrag.el
  if (!el) return
  if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId)
  el.classList.remove('is-dragging')
  rowDrag.el = null
}

function onRowClickCapture(e: MouseEvent) {
  if (rowDrag.moved) {
    e.stopPropagation()
    e.preventDefault()
    rowDrag.moved = false
  }
}

// Arrow buttons: move a row by most of its visible width.
const rowEls = new Map<string, HTMLElement>()
const rowEdges = ref<Record<string, { start: boolean; end: boolean }>>({})

// Function refs run on every render, so only act when the element actually changes,
// and only write state when the edge values differ (otherwise this would re-render forever).
function setRowEl(uuid: string, el: any) {
  if (el) {
    if (rowEls.get(uuid) === el) return
    rowEls.set(uuid, el as HTMLElement)
    nextTick(() => updateRowEdges(uuid))
  } else {
    rowEls.delete(uuid)
  }
}

function updateRowEdges(uuid: string) {
  const el = rowEls.get(uuid)
  if (!el) return
  const start = el.scrollLeft <= 8
  const end = el.scrollLeft + el.clientWidth >= el.scrollWidth - 8
  const prev = rowEdges.value[uuid]
  if (prev && prev.start === start && prev.end === end) return
  rowEdges.value[uuid] = { start, end }
}

function scrollRow(uuid: string, dir: 1 | -1) {
  const el = rowEls.get(uuid)
  if (!el) return
  el.scrollBy({ left: dir * Math.max(200, el.clientWidth * 0.8), behavior: 'smooth' })
}

function refreshAllRowEdges() {
  rowEls.forEach((_el, uuid) => updateRowEdges(uuid))
}

onMounted(() => window.addEventListener('resize', refreshAllRowEdges, { passive: true }))
onUnmounted(() => window.removeEventListener('resize', refreshAllRowEdges))

// ── CASHIER PROFILE & SHIFT DETAILS ─────────────────────────────────────────
const currentCashier = computed(() => {
  if (!device.value?.active_staff) return null
  const staff = staffList.value.find((s: any) => s.uuid === device.value.active_staff.uuid)
  const uuid = device.value.active_staff.uuid || ''
  const employeeNumber = staff?.employee_number || `EMP-${uuid.replace(/-/g, '').slice(0, 6).toUpperCase()}`
  return {
    uuid,
    name: staff ? `${staff.firstname} ${staff.lastname}` : (device.value.active_staff.name || device.value.active_staff.firstname),
    firstname: device.value.active_staff.firstname,
    lastname: staff?.lastname || '',
    role: staff?.role || 'Cashier',
    employeeNumber,
    activeSince: device.value.active_since,
  }
})

const shiftStats = ref({
  todayCount: 0,
  todayTotal: 0,
})

async function refreshShiftStats() {
  try {
    const res = await devicePosService.getTransactions()
    if (res?.success) {
      shiftStats.value = {
        todayCount: res.today_count ?? (res.transactions?.length || 0),
        todayTotal: res.today_total ?? 0,
      }
    }
  } catch {
    // silent fallback
  }
}

// ── CASH DRAWER ────────────────────────────────────────────────────────────
// One drawer per register. Sales need it open; with handover counts on, a new cashier
// counts the last cashier's drawer before selling.
const drawer = ref<CashDrawerState | null>(null)
const drawerPanel = ref<null | 'open' | 'manage' | 'takeover' | 'after-hours'>(null)
const drawerRequired = ref(false) // opened because sales wait on it: can't be dismissed

async function refreshDrawer() {
  try {
    const res = await devicePosService.getCashDrawer()
    if (res.success) drawer.value = res.drawer
  } catch {
    // keep the last known state
  }
}

// Signed in and the drawer isn't ready for sales.
const drawerGate = computed<'open' | 'takeover' | null>(() => {
  if (!device.value?.active_staff || posClosed.value || !drawer.value) return null
  if (drawer.value.status === 'closed') return 'open'
  if (drawer.value.status === 'handover') return 'takeover'
  return null
})

function syncDrawerGate() {
  if (drawerGate.value && !drawerPanel.value) {
    drawerPanel.value = drawerGate.value
    drawerRequired.value = true
  }
}
watch(drawerGate, syncDrawerGate)

function closeDrawerPanel() {
  drawerPanel.value = null
  drawerRequired.value = false
  // Closing the drawer at the end of the day leaves the register needing a new one.
  nextTick(syncDrawerGate)
}

function openDrawerManage() {
  if (drawer.value?.status === 'open') drawerPanel.value = 'manage'
}

const cashOnHand = computed(() => drawer.value?.status === 'open' ? drawer.value.session?.expected_cash ?? null : null)
const drawerOpenAfterHours = computed(() => !!posClosed.value && !!drawer.value?.session)

interface CartAddon {
  uuid: string
  name: string
  price: number
  quantity: number // per drink
}

// One line per item + temperature + size + add-ons, so a Large with Oreo and a plain Large are separate lines.
interface CartItem {
  line_key: string
  uuid: string
  menu_name: string
  base_price: number
  size_uuid: string | null
  size_name: string | null
  temperature: Temperature | null // items sold hot and iced only
  addons: CartAddon[]
  unit_price: number // size (or base) price, hot or iced, + add-ons, per drink
  quantity: number
  picture?: string
}

const cart = ref<CartItem[]>([])

function getItemUnitPrice(item: CartItem) {
  return item.unit_price
}

// "Iced Large · 2x Oreo Crumbles" under the item name.
function lineDetails(item: CartItem) {
  const variant = variantLabel(item.temperature, item.size_name)
  const parts = variant ? [variant] : []
  for (const a of item.addons) parts.push(a.quantity > 1 ? `${a.quantity}x ${a.name}` : a.name)
  return parts.join(' · ')
}

const baseItemsTotal = computed(() => {
  return cart.value.reduce((sum, item) => sum + (item.unit_price * item.quantity), 0);
})

const subtotal = computed(() => baseItemsTotal.value)

const selectedDiscountType = ref<'none'|'PWD'|'Senior'>('none')
const selectedOrderType = ref<PosOrderType>('dine_in')
const orderTypeOptions: { value: PosOrderType; label: string; icon: string }[] = [
  { value: 'dine_in', label: 'Dine In', icon: 'heroicons:building-storefront' },
  { value: 'take_out', label: 'Take Out', icon: 'heroicons:shopping-bag' },
  { value: 'delivery', label: 'Delivery', icon: 'heroicons:truck' },
]

const discountAmount = computed(() => {
  if (selectedDiscountType.value === 'none') return 0
  return subtotal.value * 0.20 // 20% discount
})

const total = computed(() => subtotal.value - discountAmount.value)

// -- ORDER NOTICE (stock limits, undo) --------------------------------------
const orderNotice = ref<{ text: string, restore?: CartItem[] } | null>(null)
let noticeTimer: any
function showNotice(text: string, restore?: CartItem[]) {
  orderNotice.value = { text, restore }
  clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => { orderNotice.value = null }, restore ? 8000 : 4000)
}
onUnmounted(() => clearTimeout(noticeTimer))

function undoClear() {
  if (orderNotice.value?.restore) cart.value = orderNotice.value.restore
  orderNotice.value = null
}

// Servings left for a menu item, or Infinity when the menu does not track it.
function stockLimit(uuid: string) {
  const menuItem = menuItems.value.find(i => i.uuid === uuid)
  const stock = Number(menuItem?.available_stock)
  return menuItem?.available_stock != null && Number.isFinite(stock) ? stock : Infinity
}

// Every size and add-on combination of an item draws from the same servings.
function inCart(uuid: string) {
  return cart.value.reduce((n, i) => n + (i.uuid === uuid ? i.quantity : 0), 0)
}

// Price of one drink before add-ons: the size (or base) price, or its iced price when served iced.
function variantPrice(item: any, size: { price: number; iced_price?: number | null } | null, temperature: Temperature | null) {
  if (temperature === 'iced') return Number(size ? size.iced_price : item.iced_price)
  return size ? Number(size.price) : Number(item.base_price)
}

function addLine(item: any, size: { uuid: string; name: string; price: number; iced_price?: number | null } | null, temperature: Temperature | null, addons: CartAddon[]) {
  const limit = stockLimit(item.uuid)
  if (inCart(item.uuid) >= limit) {
    showNotice(`Only ${limit} ${item.menu_name} left in stock.`)
    return false
  }

  const sorted = [...addons].sort((a, b) => a.uuid.localeCompare(b.uuid))
  const lineKey = [item.uuid, temperature ?? '', size?.uuid ?? '', ...sorted.map(a => `${a.uuid}x${a.quantity}`)].join('|')
  const existing = cart.value.find(i => i.line_key === lineKey)

  if (existing) {
    existing.quantity++
  } else {
    const price = variantPrice(item, size, temperature)
    cart.value.push({
      line_key: lineKey,
      uuid: item.uuid,
      menu_name: item.menu_name,
      base_price: Number(item.base_price),
      picture: item.picture,
      size_uuid: size?.uuid ?? null,
      size_name: size?.name ?? null,
      temperature,
      addons: sorted,
      unit_price: price + sorted.reduce((sum, a) => sum + a.price * a.quantity, 0),
      quantity: 1
    })
  }
  return true
}

function addToCart(item: any) {
  if (item.sold_out || isProcessingOrder.value) return
  // Hot or iced, sizes or add-ons to choose: ask first.
  if (item.is_hot_and_iced || item.sizes?.length || item.addons?.length) {
    openOptions(item)
    return
  }
  addLine(item, null, null, [])
}

function updateQuantity(item: CartItem, delta: number) {
  if (isProcessingOrder.value) return
  const existing = cart.value.find(i => i.line_key === item.line_key)
  if (existing) {
    if (delta > 0 && inCart(existing.uuid) + delta > stockLimit(existing.uuid)) {
      showNotice(`Only ${stockLimit(existing.uuid)} ${existing.menu_name} left in stock.`)
      return
    }
    existing.quantity += delta
    if (existing.quantity <= 0) {
      cart.value = cart.value.filter(i => i.line_key !== item.line_key)
    }
  }
}

// -- SIZE AND ADD-ON PICKER -------------------------------------------------
const optionsItem = ref<any | null>(null)
const optionsSizeUuid = ref<string | null>(null)
const optionsTemperature = ref<Temperature | null>(null)
const optionsAddonQty = ref<Record<string, number>>({})

function openOptions(item: any) {
  optionsItem.value = item
  optionsSizeUuid.value = item.sizes?.length === 1 ? item.sizes[0].uuid : null
  optionsTemperature.value = null
  optionsAddonQty.value = {}
}

function closeOptions() {
  optionsItem.value = null
}

// Most of an add-on one drink can have: its own limit, or the register's cap when it has none.
// quantity_cap comes from the API; the fallback matches MenuAddon::MAX_QUANTITY_LIMIT.
function addonCap(addon: any): number {
  return addon.quantity_cap ?? addon.max_quantity ?? 10
}

function setAddonQty(addon: any, qty: number) {
  optionsAddonQty.value = { ...optionsAddonQty.value, [addon.uuid]: Math.max(0, Math.min(addonCap(addon), qty)) }
}

const optionsSize = computed(() => optionsItem.value?.sizes?.find((s: any) => s.uuid === optionsSizeUuid.value) ?? null)

const optionsAddons = computed<CartAddon[]>(() =>
  (optionsItem.value?.addons ?? [])
    .filter((a: any) => (optionsAddonQty.value[a.uuid] ?? 0) > 0)
    .map((a: any) => ({ uuid: a.uuid, name: a.name, price: Number(a.price), quantity: optionsAddonQty.value[a.uuid] }))
)

const optionsNeedsSize = computed(() => !!optionsItem.value?.sizes?.length && !optionsSize.value)
const optionsNeedsTemperature = computed(() => !!optionsItem.value?.is_hot_and_iced && !optionsTemperature.value)

// What the Add button asks for while something is still missing.
const optionsMissing = computed(() => {
  if (optionsNeedsTemperature.value && optionsNeedsSize.value) return 'Pick hot or iced and a size'
  if (optionsNeedsTemperature.value) return 'Pick hot or iced'
  if (optionsNeedsSize.value) return 'Pick a size'
  return null
})

// A size's price as shown on its button: the iced price once Iced is picked.
function sizePriceShown(size: any) {
  return optionsTemperature.value === 'iced' ? size.iced_price : size.price
}

const optionsPrice = computed(() => {
  if (!optionsItem.value) return 0
  const base = variantPrice(optionsItem.value, optionsSize.value, optionsTemperature.value)
  return base + optionsAddons.value.reduce((sum, a) => sum + a.price * a.quantity, 0)
})

function confirmOptions() {
  if (!optionsItem.value || optionsMissing.value) return
  if (addLine(optionsItem.value, optionsSize.value, optionsTemperature.value, optionsAddons.value)) closeOptions()
}

function clearCart() {
  if (isProcessingOrder.value || cart.value.length === 0) return
  const snapshot = cart.value.map(i => ({ ...i }))
  cart.value = []
  showNotice('Order cleared.', snapshot)
}

// Payment Modal State

const selectedPaymentMethod = ref('cash')
const amountTendered = ref<number | string>('')
const referenceNumber = ref('')
const discountIdNumber = ref('')
const discountIdImage = ref('')
const isCameraModalOpen = ref(false)
const discountFileInputRef = ref<HTMLInputElement | null>(null)
const previewIdPhotoModalOpen = ref(false)

function openCameraForDiscount() {
  isCameraModalOpen.value = true
}

function onDiscountPhotoCaptured(dataUrl: string) {
  discountIdImage.value = dataUrl
}

function triggerDiscountUpload() {
  discountFileInputRef.value?.click()
}

function onDiscountFileSelected(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target?.files?.[0]
  if (!file) return

  const reader = new FileReader()
  reader.onload = (e) => {
    const raw = e.target?.result as string
    if (!raw) return
    const img = new Image()
    img.onload = () => {
      const canvas = document.createElement('canvas')
      const maxDim = 1280
      let { width, height } = img
      if (width > maxDim || height > maxDim) {
        if (width > height) {
          height = Math.round((height * maxDim) / width)
          width = maxDim
        } else {
          width = Math.round((width * maxDim) / height)
          height = maxDim
        }
      }
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      ctx?.drawImage(img, 0, 0, width, height)
      discountIdImage.value = canvas.toDataURL('image/jpeg', 0.85)
    }
    img.src = raw
  }
  reader.readAsDataURL(file)
  target.value = ''
}

function removeDiscountPhoto() {
  discountIdImage.value = ''
}

const isDiscountPhotoValid = computed(() => {
  if (selectedDiscountType.value === 'none') return true
  return !!discountIdImage.value
})

const changeAmount = computed(() => {
  if (selectedPaymentMethod.value !== 'cash') return 0
  const tendered = Number(amountTendered.value)
  return tendered > total.value ? tendered - total.value : 0
})

const isDiscountIdValid = computed(() => {
  if (selectedDiscountType.value === 'none') return true
  if (selectedDiscountType.value === 'PWD') {
    // Must strictly follow 03-5416-000-0000021 (2-4-3-7 digits)
    return /^\d{2}-\d{4}-\d{3}-\d{7}$/.test(discountIdNumber.value)
  }
  if (selectedDiscountType.value === 'Senior') {
    // Must follow OSCA-XXXXX (4 to 7 characters, max 12 chars total)
    return /^OSCA-[A-Z0-9]{4,7}$/.test(discountIdNumber.value)
  }
  return true
})

function formatDiscountId() {
  if (selectedDiscountType.value === 'PWD') {
    // Format must follow: 03-5416-000-0000021 (max 16 digits, 19 characters with hyphens, not exceed)
    const digits = discountIdNumber.value.replace(/\D/g, '').slice(0, 16)
    let formatted = ''
    if (digits.length > 0) {
      formatted += digits.slice(0, 2)
    }
    if (digits.length > 2) {
      formatted += '-' + digits.slice(2, 6)
    }
    if (digits.length > 6) {
      formatted += '-' + digits.slice(6, 9)
    }
    if (digits.length > 9) {
      formatted += '-' + digits.slice(9, 16)
    }
    discountIdNumber.value = formatted
  } else if (selectedDiscountType.value === 'Senior') {
    // Format: OSCA-XXXXXXX (max 12 characters, not exceed)
    let val = discountIdNumber.value.toUpperCase().replace(/\s+/g, '')
    if (val.length === 0) {
      discountIdNumber.value = ''
      return
    }
    if (!val.startsWith('OSCA')) {
      val = 'OSCA-' + val.replace(/[^A-Z0-9]/g, '')
    } else if (val.startsWith('OSCA') && !val.startsWith('OSCA-') && val.length > 4) {
      val = 'OSCA-' + val.slice(4).replace(/[^A-Z0-9]/g, '')
    } else if (val.startsWith('OSCA-')) {
      val = 'OSCA-' + val.slice(5).replace(/[^A-Z0-9]/g, '')
    }
    discountIdNumber.value = val.slice(0, 12)
  }
}

const canCheckout = computed(() => {
  if (cart.value.length === 0) return false
  if (!isOnline.value) return false
  if (selectedDiscountType.value !== 'none') {
    if (!isDiscountIdValid.value || !isDiscountPhotoValid.value) {
      return false
    }
  }
  if (selectedPaymentMethod.value === 'cash') {
    return Number(amountTendered.value) >= total.value
  }
  if (selectedPaymentMethod.value === 'card' || selectedPaymentMethod.value === 'ewallet') {
    return referenceNumber.value.trim().length > 0
  }
  return true
})


watch([() => cart.value.length, total, selectedPaymentMethod, amountTendered, referenceNumber, discountIdNumber, discountIdImage, selectedDiscountType], () => { checkoutError.value = '' })

watch(selectedDiscountType, (newType) => {
  if (newType === 'none') {
    discountIdNumber.value = ''
    discountIdImage.value = ''
  }
})

const cartCount = computed(() => cart.value.reduce((n, i) => n + i.quantity, 0))

const discountOptions = [
  { value: 'none', label: 'None' },
  { value: 'PWD', label: 'PWD' },
  { value: 'Senior', label: 'Senior' },
] as const

const paymentMethods = [
  { value: 'cash', label: 'Cash', icon: 'heroicons:banknotes' },
  { value: 'card', label: 'Card', icon: 'heroicons:credit-card' },
  { value: 'ewallet', label: 'E-Wallet', icon: 'heroicons:device-phone-mobile' },
]

const shortBy = computed(() => {
  const tendered = Number(amountTendered.value)
  return tendered > 0 && tendered < total.value ? total.value - tendered : 0
})

const checkoutHint = computed(() => {
  if (!isOnline.value) return 'Offline. Reconnect to record the sale.'
  if (selectedDiscountType.value === 'PWD') {
    if (!isDiscountIdValid.value) return 'Enter complete PWD ID format: 03-5416-000-0000021 to continue.'
    if (!discountIdImage.value) return 'Upload or take a photo of the PWD ID for verification.'
  }
  if (selectedDiscountType.value === 'Senior') {
    if (!isDiscountIdValid.value) return 'Enter complete Senior (OSCA) ID format (e.g. OSCA-1234567) to continue.'
    if (!discountIdImage.value) return 'Upload or take a photo of the Senior Citizen ID for verification.'
  }
  if (selectedPaymentMethod.value === 'cash') {
    return Number(amountTendered.value) > 0 ? 'Amount tendered is less than the total.' : 'Enter the cash received to continue.'
  }
  return 'Enter the reference number to continue.'
})

const isProcessingOrder = ref(false)
const checkoutError = ref('')
const isReceiptModalOpen = ref(false)
const isPaymentModalOpen = ref(false)
const tenderInput = ref<HTMLInputElement | null>(null)
const referenceInput = ref<HTMLInputElement | null>(null)
const pwdIdInputRef = ref<HTMLInputElement | null>(null)
const seniorIdInputRef = ref<HTMLInputElement | null>(null)

function openPayment() {
  if (cart.value.length === 0 || !isOnline.value) return
  checkoutError.value = ''
  isPaymentModalOpen.value = true
}

function closePayment() {
  if (isProcessingOrder.value) return
  isPaymentModalOpen.value = false
}

// Put the cursor where the cashier types next.
watch([isPaymentModalOpen, selectedPaymentMethod], async ([open]) => {
  if (!open) return
  await nextTick()
  if (selectedDiscountType.value !== 'none' && !isDiscountIdValid.value) {
    if (selectedDiscountType.value === 'PWD') pwdIdInputRef.value?.focus()
    else if (selectedDiscountType.value === 'Senior') seniorIdInputRef.value?.focus()
  } else if (selectedPaymentMethod.value === 'cash') {
    tenderInput.value?.focus()
  } else {
    referenceInput.value?.focus()
  }
})

// An emptied cart leaves nothing to pay for.
watch(() => cart.value.length, (n) => { if (n === 0 && !isProcessingOrder.value) isPaymentModalOpen.value = false })
const completedOrderDetails = ref<any>(null)

async function completeOrder() {
  if (!canCheckout.value || isProcessingOrder.value) return
  isProcessingOrder.value = true
  checkoutError.value = ''
  try {
    const items = cart.value.map(i => ({
      uuid: i.uuid,
      quantity: i.quantity,
      size_uuid: i.size_uuid,
      temperature: i.temperature,
      addons: i.addons.map(a => ({ uuid: a.uuid, quantity: a.quantity }))
    }))
    const currentChange = changeAmount.value
    const currentTotal = total.value
    const currentMethod = selectedPaymentMethod.value
    const currentItems = [...cart.value]
    const currentStaff = device.value?.active_staff?.firstname || 'Admin'

    const fullRef = [
      referenceNumber.value.trim(),
      discountIdNumber.value.trim() ? `${selectedDiscountType.value} ID: ${discountIdNumber.value.trim()}` : ''
    ].filter(Boolean).join(' | ')

    const res = await devicePosService.checkout(
      items, 
      selectedPaymentMethod.value, 
      Number(amountTendered.value) || total.value, 
      fullRef || referenceNumber.value,
      selectedDiscountType.value !== 'none' ? selectedDiscountType.value : undefined,
      discountAmount.value,
      selectedOrderType.value,
      discountIdNumber.value.trim() || undefined,
      discountIdImage.value || undefined
    )
    if (res.success) {
      completedOrderDetails.value = {
        receiptNumber: res.receipt_number || res.transaction_uuid,
        orderType: res.order_type || selectedOrderType.value,
        items: currentItems,
        baseItemsTotal: baseItemsTotal.value,
        subtotal: subtotal.value,
        discountType: selectedDiscountType.value,
        discountAmount: discountAmount.value,
        discountIdNumber: discountIdNumber.value.trim(),
        discountIdImage: discountIdImage.value,
        total: currentTotal,
        paymentMethod: currentMethod,
        change: currentChange,
        staff: currentStaff,
        date: new Date().toLocaleString()
      }
      isPaymentModalOpen.value = false
      isReceiptModalOpen.value = true
      cart.value = []
      selectedTableForOrder.value = null
      amountTendered.value = ''
      referenceNumber.value = ''
      discountIdNumber.value = ''
      discountIdImage.value = ''
      selectedDiscountType.value = 'none'
      selectedOrderType.value = 'dine_in'
      // Servings left changed with this sale.
      devicePosService.getMenu().then((m) => { if (m.success) menuItems.value = m.items }).catch(() => {})
      refreshShiftStats()
      refreshDrawer()
    }
  } catch (e: any) {
    const status = e?.response?.status ?? e?.status
    if (e?.data?.drawer) {
      // The drawer isn't open (or another cashier still has it): the drawer screen takes over.
      drawer.value = e.data.drawer
      isPaymentModalOpen.value = false
    }
    if (status === 401) {
      posDeviceCookie.value = null
      isPaymentModalOpen.value = false
      router.push('/pos/setup')
      return
    }
    if (status == null && !e?.data) {
      // No response: the server may have recorded the sale before the connection dropped.
      checkoutError.value = 'Could not confirm the sale. Check Transactions before charging again so the customer is not charged twice.'
    } else {
      checkoutError.value = `${e?.data?.message ? e.data.message + ' ' : ''}The sale was not recorded and the order is still open. Tap Charge to try again.`
    }
  } finally {
    isProcessingOrder.value = false
  }
}

// Transactions Modal State
const isTransactionsModalOpen = ref(false)
const transactionsData = ref<any>(null)
const isLoadingTransactions = ref(false)
const transactionsError = ref('')

async function openTransactions() {
  isTransactionsModalOpen.value = true
  isLoadingTransactions.value = true
  transactionsError.value = ''
  try {
    const res = await devicePosService.getTransactions()
    if (res.success) {
      transactionsData.value = res
      shiftStats.value = {
        todayCount: res.today_count ?? (res.transactions?.length || 0),
        todayTotal: res.today_total ?? 0,
      }
    } else {
      transactionsError.value = 'Transactions could not be loaded.'
    }
  } catch (e: any) {
    transactionsError.value = navigator.onLine ? 'Transactions could not be loaded.' : 'No internet connection.'
  } finally {
    isLoadingTransactions.value = false
  }
}

// Spoilage: logged entries come out of the item's servings, so the menu's stock is reloaded.
const isSpoilageOpen = ref(false)

// Floor plan & table reservations modal
const isFloorPlanOpen = ref(false)

// Closed (opening hours): the server already signed the cashier out, so drop the session here too.
watch(posClosed, (closed) => {
  if (!closed) return
  if (device.value) device.value.active_staff = null
  selectedStaff.value = null
  isChangingPin.value = false
  clearPin()
  cart.value = []
  optionsItem.value = null
  isPaymentModalOpen.value = false
  isReceiptModalOpen.value = false
  isTransactionsModalOpen.value = false
  isSpoilageOpen.value = false
  isFloorPlanOpen.value = false
  if (drawerPanel.value !== 'after-hours') {
    drawerPanel.value = null
    drawerRequired.value = false
  }
})
const selectedTableForOrder = ref<any>(null)
const isUpdatingTableStatus = ref(false)

function openFloorPlan() {
  isFloorPlanOpen.value = true
}

function onTableSelectedFromFloorPlan(table: any) {
  selectedTableForOrder.value = { ...table, status: 'occupied' }
  selectedOrderType.value = 'dine_in'
  isFloorPlanOpen.value = false
  showNotice(table.guest_name
    ? `Assigned ${table.table_name} for ${table.guest_name}'s booking to the current order.`
    : `Assigned ${table.table_name} (Occupied) to current order.`)
}

async function freeAssignedTable() {
  if (!selectedTableForOrder.value || isUpdatingTableStatus.value) return
  const table = selectedTableForOrder.value
  isUpdatingTableStatus.value = true
  try {
    // If a booking is still coming later today on this table, it goes back to Held instead of Free.
    let next: any = null
    try {
      const r = await devicePosService.getReservations()
      const now = Date.now()
      next = (r?.reservations?.data || [])
        .filter((b: any) => b.table?.uuid === table.uuid
          && ['pending', 'confirmed'].includes(b.status)
          && new Date(b.reservation_end).getTime() > now)
        .sort((a: any, b: any) => String(a.reservation_date).localeCompare(String(b.reservation_date)))[0] || null
    } catch {
      // Bookings could not be checked; fall back to freeing the table.
    }
    const res = await devicePosService.updateTableStatus(table.uuid, next ? 'reserved' : 'available')
    if (res.success) {
      showNotice(next
        ? `${table.table_name} is back to Held for ${next.customer_name}'s booking (Customer Left).`
        : `${table.table_name} is now Available (Customer Left).`)
      selectedTableForOrder.value = null
    }
  } catch (e: any) {
    showNotice(e?.data?.message || 'Could not update table status.')
  } finally {
    isUpdatingTableStatus.value = false
  }
}

async function onSpoilageLogged() {
  try {
    const m = await devicePosService.getMenu()
    if (!m.success) return
    menuItems.value = m.items
  } catch {
    return
  }
  // The open order can now ask for more than is left; checkout re-checks, but say so now.
  for (const uuid of new Set(cart.value.map(i => i.uuid))) {
    const item = menuItems.value.find(i => i.uuid === uuid)
    if (item && inCart(uuid) > item.available_stock) showNotice(`Only ${item.available_stock} ${item.menu_name} left now. Adjust the order.`)
  }
}

function printZReading() {
  window.print()
}

async function refreshMenu() {
  try {
    const menuRes = await devicePosService.getMenu()
    if (menuRes.success) {
      categories.value = [{ uuid: 'all', name: 'All Items' }, ...menuRes.categories]
      menuItems.value = menuRes.items
    }
  } catch (err) {
    console.error('Failed to refresh menu', err)
  }
}

// Keeps available stock current when servings are adjusted or other registers sell.
useAutoRefresh(refreshMenu, { enabled: () => !!device.value })

async function onTransactionRefunded() {
  await openTransactions()
  await refreshMenu()
  await refreshDrawer() // cash refunds come out of the drawer
}

function printReceipt() {
  // Briefly hide the Z-reading and show the receipt, then print
  const zReading = document.getElementById('z-reading-print')
  const receiptTicket = document.getElementById('receipt-print')
  if(zReading) zReading.style.display = 'none'
  if(receiptTicket) receiptTicket.style.display = 'block'
  
  window.print()
  
  if(zReading) zReading.style.display = ''
  if(receiptTicket) receiptTicket.style.display = ''
}

function closeReceipt() {
  isReceiptModalOpen.value = false
  completedOrderDetails.value = null
}

const { downloadReceiptImage } = useReceiptDownload()

async function downloadCurrentReceipt() {
  if (!completedOrderDetails.value) return
  const o = completedOrderDetails.value
  await downloadReceiptImage({
    receiptNumber: o.receiptNumber,
    date: o.date || new Date(),
    cashier: o.staff,
    cafeName: device.value?.cafe_name || 'BrewSpot',
    branchName: device.value?.branch_name || 'Main Branch',
    items: (o.items || []).map((i: any) => ({
      name: i.menu_name,
      quantity: i.quantity,
      unitPrice: getItemUnitPrice(i),
      lineTotal: getItemUnitPrice(i) * (i.quantity || 1),
      sizeName: variantLabel(i.temperature, i.size_name) || null,
      addons: i.addons,
    })),
    subtotal: o.subtotal || o.baseItemsTotal || 0,
    discountType: o.discountType !== 'none' ? o.discountType : null,
    discountAmount: o.discountAmount || 0,
    total: o.total,
    orderType: formatOrderType(o.orderType),
    paymentMethod: o.paymentMethod || 'Cash',
    change: o.change,
  })
}

function exportTransactionsCSV() {
  if (!transactionsData.value || !transactionsData.value.transactions) return
  
  const headers = ['Receipt Number', 'Date', 'Staff', 'Order Type', 'Total Amount', 'Status', 'Items Count']
  const rows = transactionsData.value.transactions.map((t: any) => [
    t.receipt_number || t.uuid,
    new Date(t.created_at).toLocaleString(),
    t.staff_name,
    formatOrderType(t.order_type),
    t.total_amount,
    t.status,
    t.items_count
  ])
  
  const csvContent = [
    headers.join(','),
    ...rows.map((row: any) => row.map((field: any) => `"${field}"`).join(','))
  ].join('\n')

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = `Transactions_${new Date().toISOString().split('T')[0]}.csv`
  link.click()
}

function formatCurrency(amount: number) {
  return new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(amount)
}
</script>

<template>
  <div class="w-full h-full">
    <!-- Main App Interface (Hidden during printing) -->
    <div class="h-[100dvh] overflow-hidden bg-[#FFF8EA] font-sans flex flex-col text-[#2d201b] selection:bg-[#7B5A50]/20 selection:text-[#7B5A50] print:hidden">
      <!-- Loading State -->
      <div v-if="loading && !device" class="flex-1 flex items-center justify-center">
      <Icon name="heroicons:arrow-path" class="w-8 h-8 animate-spin text-gray-400" />
    </div>

    <template v-else-if="device">
      <!-- ── HEADER ───────────────────────────────────────────────────────── -->
      <header class="bg-white border-b border-[#EFECE6] px-5 py-2.5 flex items-center justify-between shadow-xs sticky top-0 z-20">
        <div class="flex-1 flex items-center gap-3 min-w-0">
          <div class="w-10 h-10 rounded-xl overflow-hidden shadow-xs ring-1 ring-[#7B5A50]/15 shrink-0 bg-[#FAF8F5] flex items-center justify-center">
            <img :src="logoIcon" alt="BrewSpot" class="w-full h-full object-cover" />
          </div>
          <div class="min-w-0">
            <h1 class="text-base font-extrabold text-[#2D201B] tracking-tight truncate leading-snug">
              {{ device.cafe_name || device.branch_name || 'BrewSpot POS' }}
            </h1>
            <div class="flex items-center gap-1.5 text-xs text-[#8A6E64] truncate">
              <span>{{ device.branch_name }}</span>
              <span class="text-gray-300">&bull;</span>
              <span class="font-medium">{{ device.name }}</span>
              <span class="inline-flex items-center px-1.5 py-0.2 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">Online</span>
            </div>
          </div>
        </div>

        <div class="flex-1 text-center hidden md:flex justify-center">
          <div class="inline-flex items-center gap-2.5 px-4 py-1.5 bg-[#FAF8F5] hover:bg-[#F5EFE6] border border-[#EFECE6] rounded-full text-xs font-bold text-[#5C453C] shadow-[0_2px_8px_rgba(0,0,0,0.02)] transition-colors">
            <span class="flex h-2 w-2 relative">
              <span class="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
              <span class="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
            </span>
            <Icon name="heroicons:clock" class="w-3.5 h-3.5 text-[#7B5A50]" />
            <span class="tracking-wide">{{ formattedTime }}</span>
          </div>
        </div>

        <div class="flex-1 flex items-center justify-end gap-2.5">
          <template v-if="device.active_staff">
            <div class="flex items-center gap-2 bg-[#FAF8F5] px-3 py-1.5 rounded-full border border-[#EFECE6] shadow-xs">
              <div class="w-6 h-6 bg-[#7B5A50] text-white rounded-full flex items-center justify-center text-xs font-bold shadow-xs">
                {{ device.active_staff.firstname?.charAt(0) || 'U' }}
              </div>
              <span class="font-bold text-xs text-[#2D201B]">{{ device.active_staff.firstname }}</span>
            </div>
            
            <button
              v-if="cashOnHand !== null"
              @click="openDrawerManage"
              title="Cash on hand: add or take out cash, or count the drawer"
              class="h-9 px-3 rounded-xl bg-[#FAF8F5] hover:bg-[#F2ECE4] border border-[#EFECE6] text-[#4A3830] text-xs font-bold transition-all shadow-xs flex items-center gap-1.5 active:scale-95"
            >
              <Icon name="heroicons:banknotes" class="w-4 h-4 text-emerald-700" />
              <span class="tabular-nums">{{ formatCurrency(cashOnHand) }}</span>
            </button>
            <button @click="isSpoilageOpen = true" title="Log servings that were thrown away" class="h-9 px-3 rounded-xl bg-[#FAF8F5] hover:bg-[#F2ECE4] border border-[#EFECE6] text-[#4A3830] text-xs font-bold transition-all shadow-xs flex items-center gap-1.5 active:scale-95">
              <Icon name="heroicons:trash" class="w-4 h-4 text-[#7B5A50]" /> 
              <span>Spoilage</span>
            </button>
            <button @click="lockRegister" title="Lock the register and clear the current order" class="h-9 w-9 rounded-xl bg-[#FAF8F5] hover:bg-red-50 hover:text-red-700 hover:border-red-200 border border-[#EFECE6] text-gray-500 transition-all shadow-xs flex items-center justify-center active:scale-95">
              <Icon name="heroicons:arrow-right-on-rectangle" class="w-4 h-4" />
            </button>
          </template>
          <template v-else>
            <CommonA2HSButton variant="badge" label="Install App (A2HS)" />
            <button @click="unregisterDevice" class="h-9 text-xs font-bold text-red-700 hover:text-red-900 transition-colors px-3">
              Unregister device
            </button>
          </template>
        </div>
      </header>

      <!-- ── CLOSED (outside opening hours) ───────────────────────────────── -->
      <main v-if="posClosed" class="flex-1 flex flex-col items-center justify-center p-4 bg-gray-50">
        <div role="status" class="w-full max-w-sm text-center">
          <div class="mx-auto mb-4 w-14 h-14 rounded-full bg-white border border-gray-200 shadow-sm flex items-center justify-center">
            <Icon name="heroicons:clock" class="w-7 h-7 text-[#7B5A50]" />
          </div>
          <h2 class="text-2xl font-bold text-gray-800">The cafe is closed</h2>
          <p class="mt-2 text-base text-gray-600">{{ closedOpensText }}</p>
          <p class="mt-1 text-sm text-gray-500">The register can only be used during operating hours. This screen unlocks on its own when the cafe opens.</p>
          <div v-if="drawerOpenAfterHours" class="mt-6 rounded-xl border border-amber-300 bg-amber-50 p-4 text-left">
            <p class="text-sm font-semibold text-amber-900">The cash drawer is still open</p>
            <p class="mt-0.5 text-sm text-amber-900">Count it before leaving so tomorrow starts clean.</p>
            <button
              type="button"
              class="mt-3 w-full h-12 rounded-xl bg-[#7B5A50] hover:bg-[#65463D] text-white font-semibold text-sm"
              @click="drawerPanel = 'after-hours'"
            >Count and close drawer</button>
          </div>
        </div>
      </main>

      <!-- ── LOCK SCREEN ──────────────────────────────────────────────────── -->
      <main v-else-if="!device.active_staff" class="flex-1 flex flex-col items-center justify-center p-4 bg-gray-50">
        
        <!-- STEP 1: Select Staff -->
        <div v-if="!selectedStaff" class="w-full max-w-3xl">
          <h2 class="text-2xl font-bold text-gray-800 text-center mb-6">Select Staff</h2>
          
          <div class="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 gap-3">
            <button 
              v-for="staff in staffList" 
              :key="staff.uuid"
              @click="selectStaffForUnlock(staff)"
              class="bg-white border border-gray-200 rounded-lg p-4 flex flex-col items-center gap-2 hover:border-gray-400 hover:shadow-sm transition-all group"
            >
              <div class="w-12 h-12 rounded-full bg-gray-100 text-[#7B5A50] flex items-center justify-center text-2xl font-bold group-hover:bg-[#7B5A50] group-hover:text-white transition-colors">
                {{ staff.firstname.charAt(0) }}
              </div>
              <div class="text-center">
                <p class="font-semibold text-gray-800 text-base">{{ staff.firstname }}</p>
                <p class="text-sm text-gray-500">{{ staff.role }}</p>
              </div>
            </button>
          </div>
        </div>

        <!-- STEP 2: PIN Entry -->
        <div v-else class="w-full max-w-[280px]">
          <div class="text-center mb-4">
            <h2 class="text-xl font-bold text-gray-800">{{ selectedStaff.firstname }}</h2>
            <p class="text-base text-gray-500">
              {{ isChangingPin ? 'Enter new PIN' : 'Enter PIN to unlock' }}
            </p>
            <p class="text-xs text-gray-400 mt-1">
              Type on keyboard or use keypad
            </p>
          </div>

          <div v-if="errorMessage" class="mb-4 p-2 bg-red-50 text-red-700 border border-red-200 rounded-md text-sm font-medium text-center">
            {{ errorMessage }}
          </div>

          <!-- PIN Display -->
          <div class="flex justify-center gap-2 mb-6">
            <div v-for="i in 6" :key="i" class="w-8 h-10 rounded-md border flex items-center justify-center text-2xl transition-colors"
                 :class="(isChangingPin ? newPinInput.length : pinInput.length) >= i ? 'border-[#7B5A50] bg-[#7B5A50] text-white' : 'border-gray-300 bg-white'">
              <span v-if="(isChangingPin ? newPinInput.length : pinInput.length) >= i">•</span>
            </div>
          </div>

          <!-- Numpad -->
          <div class="grid grid-cols-3 gap-2 mb-4">
            <button v-for="n in ['1','2','3','4','5','6','7','8','9']" :key="n" @click="handleNumpad(n)" 
                    class="bg-white border border-gray-200 rounded-lg h-12 text-xl font-semibold text-gray-800 hover:bg-gray-50 active:bg-gray-200 active:scale-95 transition-all shadow-sm select-none"
                    :class="{ 'ring-2 ring-[#7B5A50] bg-gray-100 scale-95': activePinKey === n }">
              {{ n }}
            </button>
            <button @click="cancelUnlock" aria-label="Choose a different staff member" class="bg-gray-100 border border-gray-200 rounded-lg h-12 text-sm font-semibold text-gray-600 hover:bg-gray-200 active:scale-95 transition-all select-none"
                    :class="{ 'ring-2 ring-gray-400 bg-gray-200 scale-95': activePinKey === 'Escape' }">
              Cancel
            </button>
            <button @click="handleNumpad('0')" class="bg-white border border-gray-200 rounded-lg h-12 text-xl font-semibold text-gray-800 hover:bg-gray-50 active:bg-gray-200 active:scale-95 transition-all shadow-sm select-none"
                    :class="{ 'ring-2 ring-[#7B5A50] bg-gray-100 scale-95': activePinKey === '0' }">
              0
            </button>
            <button @click="handleBackspace" aria-label="Delete last digit" class="bg-gray-100 border border-gray-200 rounded-lg h-12 flex items-center justify-center text-gray-600 hover:bg-gray-200 active:scale-95 transition-all select-none"
                    :class="{ 'ring-2 ring-[#7B5A50] bg-gray-200 scale-95': activePinKey === 'Backspace' }">
              <Icon name="heroicons:backspace" class="w-5 h-5" />
            </button>
          </div>

          <button 
            @click="submitPin" 
            class="w-full bg-[#7B5A50] hover:bg-[#65463D] text-white font-semibold rounded-lg py-3 text-base transition-all shadow-sm flex items-center justify-center gap-2 select-none"
            :class="{ 'ring-2 ring-[#533830] bg-[#533830] scale-[0.98]': activePinKey === 'Enter' }"
            :disabled="loading"
          >
            <Icon v-if="loading" name="heroicons:arrow-path" class="w-4 h-4 animate-spin" />
            {{ isChangingPin ? 'SET NEW PIN' : 'UNLOCK' }}
          </button>
        </div>

      </main>

      <!-- ── ACTIVE REGISTER (UNLOCKED) ───────────────────────────────────── -->
      <main v-else class="flex-1 flex overflow-hidden bg-[#F5F6F8]">
        <!-- ── COLUMN 1: LEFT NAV & FILTERS ─────────────────────────────── -->
        <aside class="w-60 lg:w-64 shrink-0 flex flex-col p-3.5 gap-3.5 overflow-y-auto border-r border-[#E8E2D8] bg-white shadow-[2px_0_12px_rgba(0,0,0,0.015)] z-1">
          <!-- Search Pill -->
          <div class="relative w-full">
            <Icon name="heroicons:magnifying-glass" class="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[#7B5A50]/70" />
            <input 
              v-model="searchQuery" 
              type="text" 
              placeholder="Search..." 
              class="w-full bg-[#FAF8F5] border border-[#EFECE6] rounded-full pl-10 pr-8 h-10 text-xs text-[#2D201B] placeholder:text-gray-400 shadow-xs focus:outline-none focus:bg-white focus:border-[#7B5A50] focus:ring-1 focus:ring-[#7B5A50] transition-all"
            />
            <button 
              v-if="searchQuery" 
              @click="searchQuery = ''"
              aria-label="Clear search"
              class="absolute right-2 top-1/2 -translate-y-1/2 w-6 h-6 flex items-center justify-center text-gray-400 hover:text-[#7B5A50] rounded-full"
            >
              <Icon name="heroicons:x-mark" class="w-3.5 h-3.5" />
            </button>
          </div>

          <!-- Perforated Divider -->
          <div class="border-b border-dashed border-[#E8E2D8] my-0.5"></div>

          <!-- Quick Navigation Tiles (4 Squircle Tiles: Home, Tables, Orders, Refresh) -->
          <div class="grid grid-cols-2 gap-2.5">
            <!-- Home -->
            <button
              @click="selectedCategory = 'all'; searchQuery = ''"
              class="h-22 rounded-2xl p-2.5 flex flex-col items-center justify-center gap-1.5 transition-all text-center select-none active:scale-95"
              :class="selectedCategory === 'all' && !searchQuery
                ? 'bg-[#7B5A50] text-white shadow-md shadow-[#7B5A50]/20 border border-[#7B5A50]'
                : 'bg-[#FAF8F5] text-[#4A3830] hover:bg-[#F5EFE6] border border-[#EFECE6] hover:border-[#7B5A50]/40 shadow-xs'"
            >
              <Icon name="heroicons:home" class="w-5 h-5" :class="selectedCategory === 'all' && !searchQuery ? 'text-white' : 'text-[#7B5A50]'" />
              <span class="text-xs font-bold">Home</span>
            </button>

            <!-- Tables -->
            <button
              @click="openFloorPlan"
              title="View floor plan and table reservations"
              class="h-22 rounded-2xl p-2.5 flex flex-col items-center justify-center gap-1.5 transition-all text-center select-none shadow-xs active:scale-95 relative"
              :class="selectedTableForOrder
                ? 'border-emerald-500 bg-emerald-50/70 text-emerald-900 border'
                : 'bg-[#FAF8F5] text-[#4A3830] hover:bg-[#F5EFE6] border border-[#EFECE6] hover:border-[#7B5A50]/40'"
            >
              <div v-if="selectedTableForOrder" class="absolute top-2 right-2 w-2 h-2 rounded-full bg-emerald-500 ring-2 ring-white"></div>
              <Icon name="heroicons:squares-2x2" class="w-5 h-5" :class="selectedTableForOrder ? 'text-emerald-700' : 'text-[#7B5A50]'" />
              <span class="text-xs font-bold truncate w-full">
                {{ selectedTableForOrder ? selectedTableForOrder.table_name : 'Tables' }}
              </span>
            </button>

            <!-- Transactions -->
            <button
              @click="openTransactions"
              title="View today's transactions"
              class="h-22 rounded-2xl p-2.5 flex flex-col items-center justify-center gap-1.5 transition-all text-center select-none bg-[#FAF8F5] text-[#4A3830] hover:bg-[#F5EFE6] border border-[#EFECE6] hover:border-[#7B5A50]/40 shadow-xs active:scale-95"
            >
              <Icon name="heroicons:document-text" class="w-5 h-5 text-[#7B5A50]" />
              <span class="text-xs font-bold">Transactions</span>
            </button>

            <!-- Refresh Menu -->
            <button
              @click="loadDeviceData"
              title="Refresh menu and stock"
              class="h-22 rounded-2xl p-2.5 flex flex-col items-center justify-center gap-1.5 transition-all text-center select-none bg-[#FAF8F5] text-[#4A3830] hover:bg-[#F5EFE6] border border-[#EFECE6] hover:border-[#7B5A50]/40 shadow-xs active:scale-95"
            >
              <Icon name="heroicons:arrow-path" class="w-5 h-5 text-[#7B5A50]" :class="{'animate-spin': loading}" />
              <span class="text-xs font-bold">Refresh</span>
            </button>
          </div>

          <!-- Perforated Divider -->
          <div class="border-b border-dashed border-[#E8E2D8] my-0.5 shrink-0"></div>

          <!-- Cashier Info & Shift Details Card (Below navbar tiles) -->
          <div class="mt-auto shrink-0 pt-0.5">
            <PosCashierInfoCard
              :cashier="currentCashier"
              :device-name="device?.name || 'Register 1'"
              :branch-name="device?.branch_name || ''"
              :cafe-name="device?.cafe_name || 'BrewSpot'"
              :today-orders-count="shiftStats.todayCount"
              :today-total-amount="shiftStats.todayTotal"
              :cash-on-hand="cashOnHand"
              @open-transactions="openTransactions"
              @open-drawer="openDrawerManage"
            />
          </div>
        </aside>

        <!-- ── COLUMN 2: CENTER MENU CATALOG ────────────────────────────── -->
        <section class="flex-1 flex flex-col overflow-hidden p-4 min-w-0" aria-label="Menu Items">
          <!-- Banners -->
          <div v-if="!isOnline" role="status" class="mb-3 px-4 py-2 bg-amber-100 text-amber-900 text-xs font-semibold rounded-2xl border border-amber-300">
            Offline. You can build orders, but sales can't be recorded until the connection returns.
          </div>
          <div v-else-if="loadError" role="alert" class="mb-3 px-4 py-2 bg-red-50 text-red-800 text-xs font-semibold rounded-2xl border border-red-200 flex items-center justify-between gap-3">
            <span>{{ loadError }} The menu may be out of date.</span>
            <button @click="loadDeviceData" class="font-bold underline">Try again</button>
          </div>

          <!-- Catalog Header / Filter Bar -->
          <div class="flex items-center justify-between mb-3.5 px-1 shrink-0">
            <div>
              <h2 class="text-base font-bold text-[#2D201B]">
                {{ categories.find(c => c.uuid === selectedCategory)?.name || 'Menu Catalog' }}
              </h2>
              <p class="text-xs text-[#8A6E64]">
                Showing {{ filteredItems.length }} {{ filteredItems.length === 1 ? 'item' : 'items' }}
              </p>
            </div>

            <!-- Horizontal quick chips -->
            <div class="flex items-center gap-1.5 overflow-x-auto hide-scrollbar max-w-md">
              <button 
                v-for="cat in categories.slice(0, 6)" 
                :key="cat.uuid"
                @click="selectedCategory = cat.uuid"
                class="whitespace-nowrap px-3 py-1.5 rounded-full text-xs font-semibold transition-all shrink-0"
                :class="selectedCategory === cat.uuid
                  ? 'bg-[#7B5A50] text-white shadow-sm'
                  : 'bg-white border border-[#EFECE6] text-gray-600 hover:bg-gray-50'"
              >
                {{ cat.name }}
              </button>
            </div>
          </div>

          <!-- Items Grid (3 Columns with Circular Food Photos matching reference) -->
          <div class="soft-scroll flex-1 overflow-y-auto pr-1.5 pb-20">
            <div v-if="filteredItems.length === 0" class="h-64 flex flex-col items-center justify-center text-center p-8 text-gray-500">
              <Icon name="heroicons:magnifying-glass" class="w-10 h-10 mb-2 text-gray-300" />
              <p class="text-sm font-semibold text-gray-700">No menu items found</p>
              <p class="text-xs text-gray-400 mt-1">{{ searchQuery.trim() ? `No results for "${searchQuery.trim()}"` : 'This category has no items yet.' }}</p>
            </div>

            <!-- All Items: one swipeable row per category -->
            <div v-else-if="isGroupedView" class="space-y-6">
              <section
                v-for="group in itemsByCategory"
                :key="group.uuid"
                :aria-labelledby="`cat-row-${group.uuid}`"
              >
                <div class="mb-2.5 flex items-center justify-between gap-3 px-1">
                  <h3 :id="`cat-row-${group.uuid}`" class="flex items-baseline gap-2 text-sm font-bold text-[#2D201B]">
                    {{ group.name }}
                    <span class="text-xs font-medium text-[#8A6E64] tabular-nums">{{ group.items.length }}</span>
                  </h3>
                  <div class="flex items-center gap-1">
                    <button
                      type="button"
                      class="row-arrow grid size-9 place-items-center rounded-full border border-[#EFECE6] bg-white text-[#7B5A50] disabled:opacity-30"
                      :disabled="rowEdges[group.uuid]?.start ?? true"
                      :aria-label="`Scroll ${group.name} left`"
                      @click="scrollRow(group.uuid, -1)"
                    >
                      <Icon name="heroicons:chevron-left-20-solid" class="size-4" />
                    </button>
                    <button
                      type="button"
                      class="row-arrow grid size-9 place-items-center rounded-full border border-[#EFECE6] bg-white text-[#7B5A50] disabled:opacity-30"
                      :disabled="rowEdges[group.uuid]?.end ?? true"
                      :aria-label="`Scroll ${group.name} right`"
                      @click="scrollRow(group.uuid, 1)"
                    >
                      <Icon name="heroicons:chevron-right-20-solid" class="size-4" />
                    </button>
                    <button
                      v-if="group.uuid !== '__other'"
                      type="button"
                      class="ml-1 rounded-full px-3 py-1.5 text-xs font-semibold text-[#7B5A50] transition-colors hover:bg-[#FDF8F3]"
                      @click="selectedCategory = group.uuid"
                    >
                      See all
                    </button>
                  </div>
                </div>

                <div
                  class="row-fade relative"
                  :class="{ 'fade-start': rowEdges[group.uuid] && !rowEdges[group.uuid].start, 'fade-end': rowEdges[group.uuid] && !rowEdges[group.uuid].end }"
                >
                <div
                  :ref="(el) => setRowEl(group.uuid, el)"
                  class="cat-row hide-scrollbar -mx-1 flex gap-3 overflow-x-auto px-1 pb-2 pt-1"
                  @scroll.passive="updateRowEdges(group.uuid)"
                  @pointerdown="onRowPointerDown"
                  @pointermove="onRowPointerMove"
                  @pointerup="onRowPointerUp"
                  @pointercancel="onRowPointerUp"
                  @click.capture="onRowClickCapture"
                >
                  <MenuItemCard
                    v-for="item in group.items"
                    :key="item.uuid"
                    :item="item"
                    :category-name="group.name"
                    :price="formatCurrency(item.base_price)"
                    class="w-[148px] shrink-0 snap-start sm:w-[164px]"
                    @add="addToCart"
                  />
                </div>
                </div>
              </section>
            </div>

            <!-- A chosen category or a search: the full grid, scroll down for more -->
            <div v-else class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-4 xl:grid-cols-4 2xl:grid-cols-5 gap-3">
              <MenuItemCard
                v-for="item in filteredItems"
                :key="item.uuid"
                :item="item"
                :category-name="getCategoryName(item.category_uuid)"
                :price="formatCurrency(item.base_price)"
                @add="addToCart"
              />
            </div>
          </div>
        </section>

        <!-- ── COLUMN 3: RIGHT ORDER TICKET (Matching Reference Design) ───── -->
        <aside class="w-80 lg:w-[350px] shrink-0 bg-white rounded-[32px] border border-[#EFECE6] shadow-[0_8px_30px_rgba(0,0,0,0.04)] m-4 ml-0 flex flex-col overflow-hidden" aria-label="Current Order">
          <!-- Ticket Header with Time & Date (Matching reference top) -->
          <div class="px-6 pt-5 pb-2 flex items-center justify-between text-xs text-gray-400 font-normal shrink-0">
            <span>{{ timeOnly }}</span>
            <span>{{ dateOnly }}</span>
          </div>

          <!-- Order Title Bar -->
          <div class="px-6 pb-2.5 flex items-center justify-between border-b border-[#F0EBE3] shrink-0">
            <h2 class="text-sm font-bold text-[#2D201B] flex items-center gap-2">
              Order
              <span v-if="cartCount" class="min-w-5 h-5 px-1.5 rounded-full bg-[#7B5A50] text-white text-[11px] font-bold flex items-center justify-center tabular-nums">
                {{ cartCount }}
              </span>
            </h2>

            <button 
              v-if="cart.length" 
              @click="clearCart" 
              class="text-xs font-semibold text-red-600 hover:text-red-800 transition-colors"
            >
              Clear
            </button>
          </div>

          <!-- Order Type Selector (Dine In / Take Out / Delivery) -->
          <div class="px-4 py-2.5 border-b border-[#F0EBE3] bg-[#FAF8F5]/70 shrink-0">
            <div role="radiogroup" aria-label="Order Type" class="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-[#EFEAE2]/75 border border-[#E5DEC9]/70">
              <button
                v-for="opt in orderTypeOptions"
                :key="opt.value"
                type="button"
                role="radio"
                :aria-checked="selectedOrderType === opt.value"
                @click="selectedOrderType = opt.value"
                class="h-8 rounded-lg text-[11px] font-bold transition-all duration-150 flex items-center justify-center gap-1.5 select-none active:scale-[0.97] cursor-pointer"
                :class="selectedOrderType === opt.value
                  ? 'bg-[#7B5A50] text-white shadow-[0_1px_3px_rgba(45,32,27,0.18)]'
                  : 'text-[#5C453C] hover:text-[#2D201B] hover:bg-white/60'"
              >
                <Icon :name="opt.icon" class="w-3.5 h-3.5 shrink-0" />
                <span>{{ opt.label }}</span>
              </button>
            </div>
          </div>

          <!-- Table Assigned to Order Indicator -->
          <div v-if="selectedTableForOrder" class="px-3.5 py-2 bg-[#FDF3E7] border-b border-[#E3CFB4] flex items-center justify-between text-xs shrink-0">
            <div class="flex items-center gap-1.5 min-w-0 mr-2">
              <Icon name="heroicons:map-pin" class="w-4 h-4 text-[#7D5A50] shrink-0" />
              <span class="truncate font-bold text-[#2D201B]">{{ selectedTableForOrder.table_name }}</span>
              <span v-if="selectedTableForOrder.guest_name" class="truncate text-[#7D5A50]">{{ selectedTableForOrder.guest_name }}</span>
              <span class="shrink-0 px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#E8DEC8] text-[#5B463C]">Occupied</span>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              <button
                @click="freeAssignedTable"
                :disabled="isUpdatingTableStatus"
                class="px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold flex items-center gap-1 shadow-2xs transition-colors disabled:opacity-50"
                title="Customer has left: Mark table Available"
              >
                <Icon name="heroicons:arrow-path" v-if="isUpdatingTableStatus" class="w-3 h-3 animate-spin" />
                <Icon name="heroicons:check" v-else class="w-3 h-3" />
                <span>Customer Left</span>
              </button>
              <button
                @click="selectedTableForOrder = null"
                title="Unlink from this ticket"
                class="w-6 h-6 rounded-md hover:bg-[#F3E5D4] text-[#8B6656] hover:text-[#5B463C] flex items-center justify-center transition-colors"
              >
                <Icon name="heroicons:x-mark" class="w-4 h-4" />
              </button>
            </div>
          </div>

          <!-- Order Notice / Undo -->
          <div v-if="orderNotice" role="status" class="px-4 py-1.5 bg-gray-800 text-white text-xs flex items-center justify-between gap-2 shrink-0">
            <span>{{ orderNotice.text }}</span>
            <button v-if="orderNotice.restore" @click="undoClear" class="font-bold underline">Undo</button>
          </div>

          <!-- Ticket Items List (Matching Reference Squircle Cards with Cutlery Icon) -->
          <div class="flex-1 overflow-y-auto px-4 py-3 space-y-2.5">
            <div v-if="cart.length === 0" class="h-full flex flex-col items-center justify-center text-center p-6 text-gray-400">
              <div class="w-12 h-12 rounded-full bg-[#F5EFE6] flex items-center justify-center text-[#7B5A50] mb-2">
                <Icon name="heroicons:shopping-bag" class="w-6 h-6 opacity-60" />
              </div>
              <p class="text-sm font-semibold text-gray-700">No items in order</p>
              <p class="text-xs text-gray-400 mt-0.5">Tap any menu item to add</p>
            </div>

            <TransitionGroup v-else name="list" tag="ul" class="space-y-2.5">
              <li 
                v-for="item in cart" 
                :key="item.line_key" 
                class="bg-[#F8F9FA] hover:bg-[#F3F4F6] border border-gray-100 rounded-2xl p-3 flex items-center justify-between gap-3 transition-colors group"
              >
                <!-- Cutlery Icon (Fork & Knife SVG) -->
                <div class="w-8 h-8 rounded-xl bg-white flex items-center justify-center text-gray-500 shadow-xs shrink-0">
                  <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M18 2v6a3 3 0 0 1-3 3 3 3 0 0 1-3-3V2"/>
                    <path d="M15 2v12a2 2 0 0 1-2 2h-1"/>
                    <path d="M5 2v7a2 2 0 0 0 2 2h1"/>
                    <path d="M8 2v20"/>
                  </svg>
                </div>

                <div class="min-w-0 flex-1">
                  <p class="font-bold text-xs text-[#1E1B18] truncate">{{ item.menu_name }}</p>
                  <p v-if="lineDetails(item)" class="text-[11px] text-[#8A6E64] truncate leading-tight">{{ lineDetails(item) }}</p>
                  
                  <div class="flex items-center gap-2 mt-1">
                    <button 
                      @click="updateQuantity(item, -1)" 
                      :aria-label="`Remove one ${item.menu_name}`" 
                      class="w-5 h-5 rounded-md bg-white border border-[#EFECE6] flex items-center justify-center text-gray-600 hover:bg-gray-100 text-xs font-bold transition-all active:scale-90"
                    >
                      -
                    </button>
                    <span class="text-xs font-bold text-[#2D201B] tabular-nums">{{ item.quantity }}</span>
                    <button 
                      @click="updateQuantity(item, 1)" 
                      :aria-label="`Add one ${item.menu_name}`" 
                      class="w-5 h-5 rounded-md bg-white border border-[#EFECE6] flex items-center justify-center text-gray-600 hover:bg-gray-100 text-xs font-bold transition-all active:scale-90"
                    >
                      +
                    </button>
                  </div>
                </div>

                <div class="text-right shrink-0">
                  <span class="font-bold text-xs text-[#1E1B18] tabular-nums">
                    {{ formatCurrency(getItemUnitPrice(item) * item.quantity) }}
                  </span>
                </div>
              </li>
            </TransitionGroup>
          </div>

          <!-- Perforated Ticket Notch Divider (Authentic cutout notch) -->
          <div class="relative py-2 flex items-center justify-between overflow-hidden shrink-0">
            <div class="w-4 h-7 bg-[#F5F6F8] rounded-r-full -ml-1 border-r border-[#EFECE6]"></div>
            <div class="flex-1 border-b-2 border-dashed border-[#DFDAD2] mx-2"></div>
            <div class="w-4 h-7 bg-[#F5F6F8] rounded-l-full -mr-1 border-l border-[#EFECE6]"></div>
          </div>

          <!-- Summary & Quick Payment Section -->
          <div class="px-6 pt-1 pb-5 space-y-3.5 shrink-0">
            <!-- Subtotal & Discount -->
            <div v-if="discountAmount > 0" class="flex justify-between text-xs text-red-600 font-medium">
              <span>Discount ({{ selectedDiscountType }})</span>
              <span>-{{ formatCurrency(discountAmount) }}</span>
            </div>

            <!-- Total -->
            <div class="flex items-baseline justify-between pt-1">
              <span class="text-sm font-semibold text-gray-400">Total</span>
              <span class="text-2xl font-bold text-[#1E1B18] tabular-nums">{{ formatCurrency(total) }}</span>
            </div>

            <!-- Customer Discount Pills (PWD, Senior, None) placed directly after the total -->
            <div class="space-y-1 pt-0.5">
              <div class="flex items-center justify-between">
                <span class="text-[11px] font-semibold text-gray-400 uppercase tracking-wider">Discount</span>
                <span v-if="selectedDiscountType !== 'none'" class="text-[11px] font-bold text-red-600">20% OFF</span>
              </div>
              <div role="radiogroup" aria-label="Customer Discount" class="grid grid-cols-3 gap-1.5">
                <button
                  v-for="d in discountOptions"
                  :key="d.value"
                  type="button"
                  role="radio"
                  :aria-checked="selectedDiscountType === d.value"
                  @click="selectedDiscountType = d.value"
                  :disabled="cart.length === 0"
                  class="h-8 rounded-xl border text-[11px] font-bold transition-all flex items-center justify-center select-none active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed"
                  :class="selectedDiscountType === d.value
                    ? 'border-[#7B5A50] bg-[#7B5A50] text-white shadow-xs'
                    : 'border-gray-200 bg-[#F8F9FA] text-gray-600 hover:bg-gray-100'"
                >
                  {{ d.label }}
                </button>
              </div>
            </div>

            <!-- Main Process Payment Button -->
            <button
              @click="openPayment"
              :disabled="cart.length === 0 || !isOnline"
              class="w-full h-12 bg-[#7B5A50] hover:bg-[#65463D] text-white font-bold rounded-2xl text-sm transition-all shadow-md flex items-center justify-center gap-2 active:scale-[0.99] disabled:opacity-50 disabled:cursor-not-allowed mt-2"
            >
              <span>Process Payment</span>
            </button>
          </div>
        </aside>
      </main>

      <!-- ── PAYMENT MODAL (Extended Width, Non-Scrollable, Emil Kowalski Polish) ────────────────────────────────── -->
      <div
        v-if="isPaymentModalOpen"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pay-title"
        class="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-gray-900/40 backdrop-blur-sm print:hidden"
        @click.self="closePayment"
      >
        <div class="bg-white rounded-2xl shadow-2xl w-full max-w-[720px] flex flex-col modal-pop my-auto border border-[#EFECE6] overflow-hidden">
          <!-- Modal Header -->
          <div class="px-6 py-3 border-b border-[#EFECE6] flex items-center justify-between bg-[#FAF8F5] shrink-0">
            <div class="flex items-center gap-2.5">
              <div class="w-8 h-8 rounded-xl bg-[#7B5A50]/10 flex items-center justify-center text-[#7B5A50]">
                <Icon name="heroicons:credit-card" class="w-4.5 h-4.5" />
              </div>
              <h2 id="pay-title" class="text-base sm:text-lg font-bold text-[#2D201B]">Process Payment</h2>
              <span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#F6EBDD] text-[#3D2B24] border border-[#D5BEAA]">
                <Icon
                  :name="selectedOrderType === 'delivery' ? 'heroicons:truck' : selectedOrderType === 'take_out' ? 'heroicons:shopping-bag' : 'heroicons:building-storefront'"
                  class="w-3 h-3 text-[#7B5A50]"
                />
                {{ formatOrderType(selectedOrderType) }}
              </span>
            </div>
            <button
              @click="closePayment"
              :disabled="isProcessingOrder"
              aria-label="Close payment"
              class="w-8 h-8 flex items-center justify-center text-gray-400 hover:text-gray-700 hover:bg-white rounded-lg border border-transparent hover:border-[#EFECE6] transition-all duration-150 disabled:opacity-50 cursor-pointer active:scale-95"
            >
              <Icon name="heroicons:x-mark" class="w-4 h-4" />
            </button>
          </div>

          <!-- Modal Body (Generous non-scrollable layout) -->
          <div class="px-6 py-3.5 space-y-3">
            <fieldset :disabled="isProcessingOrder" class="m-0 border-0 p-0 min-w-0 space-y-3" :class="{ 'opacity-60': isProcessingOrder }">
              <!-- Top Row: Total Due + Payment Methods -->
              <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-1 border-b border-[#F0EBE3]">
                <div>
                  <span class="text-xs font-bold text-[#8A6E64] uppercase tracking-wider block">Total due</span>
                  <div class="flex items-baseline gap-2">
                    <span class="font-display text-2xl sm:text-3xl font-extrabold text-[#7B5A50] tabular-nums tracking-tight">{{ formatCurrency(total) }}</span>
                    <span v-if="discountAmount > 0" class="text-xs font-bold text-red-600 bg-red-50 border border-red-200 px-2 py-0.5 rounded-full">
                      {{ selectedDiscountType }} (-{{ formatCurrency(discountAmount) }})
                    </span>
                  </div>
                </div>

                <!-- Payment Method Buttons (Cash, Card, E-Wallet) -->
                <div role="radiogroup" aria-label="Payment method" class="grid grid-cols-3 gap-2 sm:w-[320px]">
                  <button
                    v-for="pm in paymentMethods"
                    :key="pm.value"
                    type="button"
                    role="radio"
                    :aria-checked="selectedPaymentMethod === pm.value"
                    @click="selectedPaymentMethod = pm.value as any"
                    class="h-10 px-3 rounded-xl border flex items-center justify-center gap-1.5 text-xs font-bold transition-all duration-150 active:scale-[0.97] cursor-pointer"
                    :class="selectedPaymentMethod === pm.value ? 'border-[#7B5A50] bg-[#FAF8F5] text-[#7B5A50] ring-1 ring-[#7B5A50] shadow-xs' : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'"
                  >
                    <Icon :name="pm.icon" class="w-4 h-4" />
                    <span>{{ pm.label }}</span>
                  </button>
                </div>
              </div>

              <!-- Main Content: Always Balanced Two-Column Layout (Emil Kowalski Craft) -->
              <div class="grid grid-cols-1 md:grid-cols-2 gap-3.5 items-stretch">
                
                <!-- ── Column 1 (Option A): Order Breakdown Card when Discount is None ── -->
                <div v-if="selectedDiscountType === 'none'" class="p-3.5 bg-[#FAF8F5] border border-[#EAE3D9] rounded-2xl flex flex-col justify-between space-y-2.5 shadow-2xs">
                  <div>
                    <div class="flex items-center justify-between pb-2 border-b border-[#EAE3D9]">
                      <span class="text-xs font-bold text-[#7B5A50] uppercase tracking-wider flex items-center gap-1.5">
                        <Icon name="heroicons:receipt-percent" class="w-4 h-4 text-[#7B5A50]" />
                        <span>Order Breakdown</span>
                      </span>
                      <span class="text-[10px] font-bold text-gray-500 bg-white border border-[#EAE3D9] px-2 py-0.5 rounded-full">
                        Standard Rate
                      </span>
                    </div>

                    <div class="space-y-2 pt-2 text-xs">
                      <div class="flex items-center justify-between text-gray-600">
                        <span>Items Count:</span>
                        <span class="font-bold text-gray-800">{{ cartCount }} {{ cartCount === 1 ? 'item' : 'items' }}</span>
                      </div>
                      <div class="flex items-center justify-between text-gray-600">
                        <span>Items Subtotal:</span>
                        <span class="font-bold text-gray-800 tabular-nums">{{ formatCurrency(baseItemsTotal) }}</span>
                      </div>
                      <div class="flex items-center justify-between text-gray-600">
                        <span>Customer Discount:</span>
                        <span class="font-semibold text-gray-500">None (0%)</span>
                      </div>
                      <div class="flex items-center justify-between text-gray-600">
                        <span>Order Mode:</span>
                        <span class="font-bold text-[#7B5A50]">{{ formatOrderType(selectedOrderType) }}</span>
                      </div>
                    </div>
                  </div>

                  <div class="p-2.5 rounded-xl bg-white border border-[#EAE3D9] text-[11px] text-[#7B5A50] flex items-center gap-2">
                    <Icon name="heroicons:information-circle" class="w-4 h-4 shrink-0 text-[#7B5A50]" />
                    <span>Senior / PWD 20% discount can be applied from the order cart before payment.</span>
                  </div>
                </div>

                <!-- ── Column 1 (Option B): PWD / Senior Citizen ID Verification when Discount Active ── -->
                <div v-else class="p-3.5 bg-[#FAF8F5] border border-[#EAE3D9] rounded-2xl flex flex-col justify-between space-y-2.5 shadow-2xs">
                  <!-- ID Number Input -->
                  <div class="space-y-1">
                    <div class="flex items-center justify-between">
                      <label :for="selectedDiscountType === 'PWD' ? 'pwd-id-input' : 'senior-id-input'" class="text-xs font-bold text-[#7B5A50] flex items-center gap-1.5 cursor-pointer">
                        <Icon name="heroicons:identification" class="w-4 h-4 text-[#7B5A50]" />
                        <span>{{ selectedDiscountType === 'PWD' ? 'PWD ID Number' : 'Senior (OSCA) ID Number' }}</span>
                        <span class="text-red-500">*</span>
                      </label>
                      <span class="text-[10px] font-bold text-red-600 bg-red-50 border border-red-200 px-2 py-0.5 rounded-full">20% Discount</span>
                    </div>
                    <input
                      :id="selectedDiscountType === 'PWD' ? 'pwd-id-input' : 'senior-id-input'"
                      :ref="selectedDiscountType === 'PWD' ? 'pwdIdInputRef' : 'seniorIdInputRef'"
                      v-model="discountIdNumber"
                      @input="formatDiscountId"
                      type="text"
                      :maxlength="selectedDiscountType === 'PWD' ? 19 : 12"
                      :placeholder="selectedDiscountType === 'PWD' ? '03-5416-000-0000021' : 'OSCA-1234567'"
                      class="w-full h-10 bg-white border border-[#D8CEBE] focus:border-[#7B5A50] focus:ring-2 focus:ring-[#7B5A50]/15 text-[#2D201B] placeholder:text-gray-400 rounded-xl px-3 text-xs sm:text-sm font-semibold tracking-wider font-mono outline-none transition-all duration-150 uppercase shadow-2xs"
                    />
                    <div class="flex items-center justify-between text-[10px] pt-0.5">
                      <span class="text-gray-500 font-mono">{{ selectedDiscountType === 'PWD' ? 'Format: 03-5416-000-0000021' : 'Format: OSCA-XXXXXXX' }}</span>
                      <span v-if="isDiscountIdValid" class="text-emerald-700 font-semibold flex items-center gap-0.5">
                        <Icon name="heroicons:check-circle" class="w-3.5 h-3.5" /> Valid
                      </span>
                      <span v-else-if="discountIdNumber" class="text-red-600 font-medium">Incomplete</span>
                    </div>
                  </div>

                  <!-- Photo Verification -->
                  <div class="pt-2 border-t border-[#EAE3D9] space-y-1.5">
                    <div class="flex items-center justify-between">
                      <span class="text-xs font-bold text-[#7B5A50] flex items-center gap-1.5">
                        <Icon name="heroicons:camera" class="w-4 h-4 text-[#7B5A50]" />
                        <span>ID Verification Photo</span>
                        <span class="text-red-500">*</span>
                      </span>
                      <span v-if="discountIdImage" class="text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full flex items-center gap-0.5">
                        <Icon name="heroicons:check" class="w-3 h-3" /> Attached
                      </span>
                      <span v-else class="text-[10px] font-bold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">Required</span>
                    </div>

                    <!-- Not Attached: Take Photo Only -->
                    <div v-if="!discountIdImage">
                      <button
                        type="button"
                        @click="openCameraForDiscount"
                        class="w-full h-10 px-3 bg-white hover:bg-[#F3EBE2] border border-[#D8CEBE] rounded-xl text-xs sm:text-sm font-bold text-[#7B5A50] flex items-center justify-center gap-2 transition-all duration-150 active:scale-[0.97] shadow-xs cursor-pointer"
                      >
                        <Icon name="heroicons:camera" class="w-4.5 h-4.5 text-[#7B5A50]" />
                        <span>Take Photo</span>
                      </button>
                    </div>

                    <!-- Attached: Thumbnail Preview Card -->
                    <div v-else class="flex items-center gap-2.5 p-1.5 bg-white rounded-xl border border-[#D8CEBE] shadow-2xs">
                      <button
                        type="button"
                        @click="previewIdPhotoModalOpen = true"
                        class="relative w-12 h-9 rounded-lg border border-gray-200 overflow-hidden shrink-0 group cursor-pointer"
                        title="View photo enlarged"
                      >
                        <img :src="discountIdImage" alt="ID Preview" class="w-full h-full object-cover" />
                        <div class="absolute inset-0 bg-black/35 opacity-0 group-hover:opacity-100 flex items-center justify-center text-white transition-opacity">
                          <Icon name="heroicons:magnifying-glass-plus" class="w-3.5 h-3.5" />
                        </div>
                      </button>
                      <div class="flex-1 min-w-0">
                        <p class="text-xs font-bold text-[#2D201B] truncate flex items-center gap-1">
                          <Icon name="heroicons:check-circle" class="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          <span>ID Photo Attached</span>
                        </p>
                        <p class="text-[10px] text-gray-500">Tap to inspect</p>
                      </div>
                      <div class="flex items-center gap-1 shrink-0">
                        <button type="button" @click="openCameraForDiscount" title="Retake" class="h-8 px-2 rounded-lg hover:bg-gray-100 text-[#7B5A50] text-xs font-semibold flex items-center gap-1 active:scale-90 cursor-pointer">
                          <Icon name="heroicons:camera" class="w-3.5 h-3.5" />
                          <span>Retake</span>
                        </button>
                        <button type="button" @click="removeDiscountPhoto" title="Remove" class="p-1.5 rounded-lg hover:bg-red-50 text-red-600 active:scale-90 cursor-pointer">
                          <Icon name="heroicons:trash" class="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                <!-- ── Column 2: Payment Details (Cash Tender OR Card/E-Wallet Reference) ── -->
                <div class="p-3.5 bg-[#FAF8F5] border border-[#EAE3D9] rounded-2xl flex flex-col justify-between space-y-2.5 shadow-2xs">
                  <!-- CASH TENDER -->
                  <template v-if="selectedPaymentMethod === 'cash'">
                    <div class="space-y-1">
                      <label for="amount-tendered-input" class="block text-xs font-bold text-gray-600 uppercase tracking-wider cursor-pointer">
                        Amount tendered
                      </label>
                      <div class="relative flex items-center">
                        <span class="absolute left-3 top-1/2 -translate-y-1/2 text-lg font-bold text-[#7B5A50] select-none pointer-events-none">&#8369;</span>
                        <input
                          id="amount-tendered-input"
                          ref="tenderInput"
                          v-model="amountTendered"
                          @keydown.enter="completeOrder"
                          type="number"
                          inputmode="decimal"
                          min="0"
                          step="0.01"
                          class="w-full h-10 bg-white border-2 border-gray-200 focus:border-[#7B5A50] focus:ring-2 focus:ring-[#7B5A50]/15 text-gray-900 rounded-xl pl-8 pr-9 text-lg font-bold tabular-nums outline-none transition-all duration-150 shadow-2xs [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                          placeholder="0.00"
                        />
                        <button
                          v-if="amountTendered"
                          type="button"
                          @click="amountTendered = ''; tenderInput?.focus()"
                          title="Clear amount"
                          class="absolute right-2 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-500 hover:text-gray-700 flex items-center justify-center transition-all duration-150 active:scale-90 cursor-pointer"
                        >
                          <Icon name="heroicons:x-mark" class="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <!-- Quick Cash Buttons -->
                    <div class="flex items-center gap-1.5 flex-wrap pt-0.5">
                      <span class="text-[11px] font-semibold text-gray-400">Quick:</span>
                      <button
                        type="button"
                        @click="amountTendered = total"
                        class="h-7 px-2.5 rounded-lg bg-white border border-[#EAE3D9] hover:bg-[#F2ECE4] text-xs font-bold text-[#7B5A50] transition-all duration-150 shadow-2xs active:scale-[0.97] cursor-pointer"
                      >
                        Exact ({{ formatCurrency(total) }})
                      </button>
                      <button
                        v-if="total < 200"
                        type="button"
                        @click="amountTendered = 200"
                        class="h-7 px-2.5 rounded-lg bg-white border border-[#EAE3D9] hover:bg-[#F2ECE4] text-xs font-bold text-[#7B5A50] transition-all duration-150 shadow-2xs active:scale-[0.97] cursor-pointer"
                      >
                        ₱200
                      </button>
                      <button
                        v-if="total < 500"
                        type="button"
                        @click="amountTendered = 500"
                        class="h-7 px-2.5 rounded-lg bg-white border border-[#EAE3D9] hover:bg-[#F2ECE4] text-xs font-bold text-[#7B5A50] transition-all duration-150 shadow-2xs active:scale-[0.97] cursor-pointer"
                      >
                        ₱500
                      </button>
                      <button
                        v-if="total < 1000"
                        type="button"
                        @click="amountTendered = 1000"
                        class="h-7 px-2.5 rounded-lg bg-white border border-[#EAE3D9] hover:bg-[#F2ECE4] text-xs font-bold text-[#7B5A50] transition-all duration-150 shadow-2xs active:scale-[0.97] cursor-pointer"
                      >
                        ₱1,000
                      </button>
                    </div>

                    <!-- Change Due / Still Needed Banner -->
                    <div
                      class="px-3 py-1.5 rounded-xl border flex justify-between items-center transition-all duration-150 shadow-2xs min-h-[38px]"
                      :class="Number(amountTendered) > 0 ? (shortBy > 0 ? 'bg-red-50/90 border-red-200 text-red-700' : 'bg-emerald-50/90 border-emerald-300 text-emerald-800') : 'bg-white border-gray-200 text-gray-500'"
                      aria-live="polite"
                    >
                      <div class="flex items-center gap-2">
                        <span class="w-2 h-2 rounded-full shrink-0" :class="Number(amountTendered) > 0 ? (shortBy > 0 ? 'bg-red-500 animate-pulse' : 'bg-emerald-500') : 'bg-gray-300'"></span>
                        <span class="text-xs font-bold uppercase tracking-wider">
                          {{ Number(amountTendered) > 0 ? (shortBy > 0 ? 'Still needed' : 'Change Due') : 'Change' }}
                        </span>
                      </div>
                      <span class="text-base sm:text-lg font-black tabular-nums tracking-tight">
                        {{ formatCurrency(Number(amountTendered) > 0 ? (shortBy > 0 ? shortBy : changeAmount) : 0) }}
                      </span>
                    </div>
                  </template>

                  <!-- CARD / E-WALLET REFERENCE NUMBER -->
                  <template v-else>
                    <div class="space-y-1">
                      <label for="reference-input" class="block text-xs font-bold text-gray-600 uppercase tracking-wider cursor-pointer">
                        Reference number <span class="text-red-500">*</span>
                      </label>
                      <input
                        id="reference-input"
                        ref="referenceInput"
                        v-model="referenceNumber"
                        @keydown.enter="completeOrder"
                        type="text"
                        class="w-full h-10 bg-white border-2 border-gray-200 focus:border-[#7B5A50] focus:ring-2 focus:ring-[#7B5A50]/15 text-gray-900 rounded-xl px-3 text-sm font-semibold outline-none transition-all duration-150 shadow-2xs"
                        :placeholder="selectedPaymentMethod === 'ewallet' ? 'From GCash / Maya app' : 'From Card POS terminal'"
                      />
                    </div>
                    <p class="text-[11px] text-gray-500 leading-tight">
                      Enter the reference number from the payment terminal or mobile confirmation receipt to complete.
                    </p>
                    <div class="p-2 rounded-xl bg-white border border-[#EAE3D9] flex items-center justify-between text-xs">
                      <span class="text-gray-600 font-semibold">Payment mode:</span>
                      <span class="font-bold text-[#7B5A50] capitalize">{{ selectedPaymentMethod === 'ewallet' ? 'E-Wallet (GCash / Maya)' : 'Credit / Debit Card' }}</span>
                    </div>
                  </template>
                </div>

              </div>
            </fieldset>
          </div>

          <!-- Modal Footer (Emil Kowalski Tactile Buttons & Spacing) -->
          <div class="px-6 py-3 border-t border-[#EFECE6] bg-[#FAF8F5] shrink-0">
            <p v-if="checkoutError" role="alert" class="mb-2 p-2 rounded-xl bg-red-50 border border-red-200 text-xs font-semibold text-red-800">{{ checkoutError }}</p>
            <div class="flex items-center gap-2.5">
              <button
                @click="closePayment"
                :disabled="isProcessingOrder"
                class="px-5 h-11 bg-white hover:bg-gray-100 border border-gray-200 text-gray-700 font-bold rounded-xl text-sm transition-all duration-150 disabled:opacity-50 cursor-pointer active:scale-[0.97]"
              >
                Cancel
              </button>
              <button
                @click="completeOrder"
                class="flex-1 h-11 bg-[#7B5A50] hover:bg-[#65463D] text-white font-bold rounded-xl text-sm sm:text-base transition-all duration-150 shadow-md active:scale-[0.97] disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
                :disabled="!canCheckout || isProcessingOrder"
              >
                <Icon v-if="isProcessingOrder" name="heroicons:arrow-path" class="w-4 h-4 animate-spin" />
                <span>{{ isProcessingOrder ? 'Recording sale...' : `Charge ${formatCurrency(total)}` }}</span>
              </button>
            </div>
            <p v-if="!canCheckout && !isProcessingOrder" class="mt-2 text-xs text-amber-900 bg-amber-50/90 border border-amber-200/80 rounded-xl px-3 py-1.5 text-center font-medium leading-tight flex items-center justify-center gap-1.5">
              <Icon name="heroicons:information-circle" class="w-3.5 h-3.5 text-amber-700 shrink-0" />
              <span>{{ checkoutHint }}</span>
            </p>
          </div>
        </div>
      </div>

      <!-- ── TODAY'S SALES ──────────────────────────────────────────────── -->
      <PosTransactionsPanel
        v-if="isTransactionsModalOpen"
        :data="transactionsData"
        :loading="isLoadingTransactions"
        :error="transactionsError"
        :branch-name="device.branch_name"
        @close="isTransactionsModalOpen = false"
        @retry="openTransactions"
        @export="exportTransactionsCSV"
        @print="printZReading"
        @refunded="onTransactionRefunded"
      />

      <!-- ── SPOILAGE ───────────────────────────────────────────────────── -->
      <PosSpoilagePanel
        v-if="isSpoilageOpen"
        :items="menuItems"
        @close="isSpoilageOpen = false"
        @logged="onSpoilageLogged"
      />

      <!-- ── CASH DRAWER ────────────────────────────────────────────────── -->
      <PosCashDrawerPanel
        v-if="drawer && drawerPanel"
        :key="drawerPanel"
        :drawer="drawer"
        :mode="drawerPanel"
        :required="drawerRequired"
        :device-name="device?.name"
        :cashier-name="currentCashier?.name"
        @update="(d) => (drawer = d)"
        @close="closeDrawerPanel"
        @lock="lockRegister"
      />

      <!-- ── FLOOR PLAN & TABLE RESERVATIONS ───────────────────────────── -->
      <FloorPlanModal
        v-if="isFloorPlanOpen"
        :show="isFloorPlanOpen"
        :branch-name="device?.branch_name"
        @close="isFloorPlanOpen = false"
        @select-table="onTableSelectedFromFloorPlan"
      />

      <!-- ── SIZE AND ADD-ON PICKER ───────────────────────────────────────── -->
      <div v-if="optionsItem" role="dialog" aria-modal="true" aria-labelledby="options-title" class="fixed inset-0 z-50 flex items-center justify-center bg-gray-900/40 backdrop-blur-sm p-4 print:hidden" @click.self="closeOptions">
        <div class="bg-white rounded-lg shadow-xl w-full max-w-md flex flex-col overflow-hidden modal-pop max-h-[92vh]">
          <div class="px-5 py-4 border-b border-gray-200 flex items-center justify-between gap-3 bg-gray-50 shrink-0">
            <h2 id="options-title" class="text-xl font-bold text-[#7B5A50] break-words">{{ optionsItem.menu_name }}</h2>
            <button @click="closeOptions" aria-label="Close" class="w-11 h-11 shrink-0 flex items-center justify-center text-gray-500 hover:text-gray-700 bg-white border border-gray-200 hover:bg-gray-100 rounded-md">
              <Icon name="heroicons:x-mark" class="w-4 h-4" />
            </button>
          </div>

          <div class="p-5 space-y-5 overflow-y-auto">
            <fieldset v-if="optionsItem.is_hot_and_iced">
              <legend class="text-sm font-semibold text-gray-600 uppercase tracking-wide mb-2">Hot or iced</legend>
              <div role="radiogroup" aria-label="Hot or iced" class="grid grid-cols-2 gap-2">
                <button
                  v-for="temp in (['hot', 'iced'] as const)"
                  :key="temp"
                  role="radio"
                  :aria-checked="optionsTemperature === temp"
                  @click="optionsTemperature = temp"
                  class="min-h-14 px-3 py-2 rounded-md border text-left transition-colors"
                  :class="optionsTemperature === temp ? 'border-[#7B5A50] bg-[#7B5A50]/10 text-[#7B5A50]' : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'"
                >
                  <span class="block font-semibold text-base leading-tight">{{ TEMPERATURE_LABELS[temp] }}</span>
                  <!-- Without sizes the price is per temperature; with sizes it shows on each size. -->
                  <span v-if="!optionsItem.sizes?.length" class="block text-sm tabular-nums">
                    {{ formatCurrency(temp === 'iced' ? optionsItem.iced_price : optionsItem.base_price) }}
                  </span>
                </button>
              </div>
            </fieldset>

            <fieldset v-if="optionsItem.sizes?.length">
              <legend class="text-sm font-semibold text-gray-600 uppercase tracking-wide mb-2">Size</legend>
              <div role="radiogroup" aria-label="Size" class="grid grid-cols-2 gap-2">
                <button
                  v-for="size in optionsItem.sizes"
                  :key="size.uuid"
                  role="radio"
                  :aria-checked="optionsSizeUuid === size.uuid"
                  @click="optionsSizeUuid = size.uuid"
                  class="min-h-14 px-3 py-2 rounded-md border text-left transition-colors"
                  :class="optionsSizeUuid === size.uuid ? 'border-[#7B5A50] bg-[#7B5A50]/10 text-[#7B5A50]' : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'"
                >
                  <span class="block font-semibold text-base leading-tight">{{ size.name }}</span>
                  <span class="block text-sm tabular-nums">{{ formatCurrency(sizePriceShown(size)) }}</span>
                </button>
              </div>
            </fieldset>

            <fieldset v-if="optionsItem.addons?.length">
              <legend class="text-sm font-semibold text-gray-600 uppercase tracking-wide mb-2">Add-ons</legend>
              <ul class="divide-y divide-gray-100 border border-gray-200 rounded-md">
                <li v-for="addon in optionsItem.addons" :key="addon.uuid" class="flex items-center gap-3 px-3 py-1.5">
                  <div class="flex-1 min-w-0">
                    <p class="font-semibold text-gray-800 text-sm break-words">{{ addon.name }}</p>
                    <p class="text-xs text-gray-500 tabular-nums">+{{ formatCurrency(addon.price) }}<template v-if="addon.max_quantity > 1"> each, up to {{ addon.max_quantity }}</template><template v-else-if="!addon.max_quantity"> each</template></p>
                  </div>
                  <div class="flex items-center">
                    <button
                      @click="setAddonQty(addon, (optionsAddonQty[addon.uuid] ?? 0) - 1)"
                      :disabled="!optionsAddonQty[addon.uuid]"
                      :aria-label="`Remove one ${addon.name}`"
                      class="w-11 h-11 flex items-center justify-center text-gray-600 hover:bg-gray-100 rounded-md disabled:opacity-30"
                    >
                      <Icon name="heroicons:minus" class="w-4 h-4" />
                    </button>
                    <span class="w-6 text-center font-semibold text-gray-800 text-base tabular-nums">{{ optionsAddonQty[addon.uuid] ?? 0 }}</span>
                    <button
                      @click="setAddonQty(addon, (optionsAddonQty[addon.uuid] ?? 0) + 1)"
                      :disabled="(optionsAddonQty[addon.uuid] ?? 0) >= addonCap(addon)"
                      :aria-label="`Add one ${addon.name}`"
                      class="w-11 h-11 flex items-center justify-center text-gray-600 hover:bg-gray-100 rounded-md disabled:opacity-30"
                    >
                      <Icon name="heroicons:plus" class="w-4 h-4" />
                    </button>
                  </div>
                </li>
              </ul>
            </fieldset>
          </div>

          <div class="px-5 pt-3 pb-5 border-t border-gray-200 shrink-0">
            <button
              @click="confirmOptions"
              :disabled="!!optionsMissing"
              class="w-full h-14 bg-[#7B5A50] hover:bg-[#65463D] text-white font-semibold rounded-md text-lg transition-colors shadow-sm flex items-center justify-between px-5 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <span>{{ optionsMissing ?? 'Add to order' }}</span>
              <span class="tabular-nums">{{ formatCurrency(optionsPrice) }}</span>
            </button>
          </div>
        </div>
      </div>

      <!-- ── RECEIPT MODAL ────────────────────────────────────────────────── -->
      <div v-if="isReceiptModalOpen && completedOrderDetails" role="dialog" aria-modal="true" aria-labelledby="receipt-title" class="fixed inset-0 z-50 flex items-center justify-center bg-gray-900/40 backdrop-blur-sm p-4">
        <div class="bg-white rounded-2xl shadow-2xl w-full max-w-sm flex flex-col overflow-hidden emil-modal-enter border-0">
          
          <!-- Header Banner with Emil Kowalski Check Animation -->
          <div class="bg-[#7B5A50] text-white text-center py-5 px-6 relative overflow-hidden shrink-0 rounded-t-2xl">
            <!-- Celebratory ambient aura -->
            <div class="absolute -top-10 left-1/2 -translate-x-1/2 w-48 h-48 bg-white/10 rounded-full blur-2xl pointer-events-none" aria-hidden="true"></div>

            <!-- Emil Kowalski Check Badge Container (Clean, no white border) -->
            <div :key="completedOrderDetails?.receiptNumber || 'receipt-badge'" class="relative w-12 h-12 mx-auto mb-2 flex items-center justify-center">
              <!-- Soft spring badge circle with NO white border -->
              <div class="emil-check-badge w-12 h-12 bg-white/20 rounded-full flex items-center justify-center">
                <!-- SVG Animated Checkmark with guaranteed stroke draw and spring pop -->
                <svg class="w-6 h-6 text-white emil-check-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path
                    d="M4.5 12.75l6 6 9-13.5"
                    class="emil-check-path"
                  />
                </svg>
              </div>
            </div>

            <!-- Staggered Title and Receipt Number -->
            <h2 id="receipt-title" class="text-xl font-bold tracking-tight emil-stagger-1">Payment Successful</h2>
            <p class="text-xs sm:text-sm text-white/80 mt-0.5 emil-stagger-2">Receipt No: <span class="font-mono font-semibold text-white">{{ completedOrderDetails.receiptNumber }}</span></p>
          </div>

          <div class="p-4 sm:p-5 flex-1 bg-[#FAF8F5] overflow-y-auto max-h-[60vh] space-y-3 emil-stagger-3">
            <div class="bg-white border border-[#EAE3D9] rounded-xl p-3.5 shadow-2xs">
              <h3 class="text-xs font-bold text-gray-700 uppercase tracking-wider mb-2.5 border-b border-[#F0EBE3] pb-2">Order Items</h3>
              <div class="space-y-2.5">
                <div v-for="item in completedOrderDetails.items" :key="item.line_key" class="flex justify-between text-xs sm:text-sm">
                  <div class="flex flex-col">
                    <span class="font-bold text-gray-900">{{ item.menu_name }}</span>
                    <span v-if="lineDetails(item)" class="text-[11px] text-gray-500">{{ lineDetails(item) }}</span>
                    <span class="text-[11px] text-gray-400">{{ item.quantity }} x {{ formatCurrency(getItemUnitPrice(item)) }}</span>
                  </div>
                  <span class="font-bold text-gray-700 tabular-nums">{{ formatCurrency(getItemUnitPrice(item) * item.quantity) }}</span>
                </div>
              </div>
            </div>

            <div class="bg-white border border-[#EAE3D9] rounded-xl p-3.5 shadow-2xs">
              <div class="flex justify-between text-xs text-gray-500 mb-1.5">
                <span>Items Subtotal</span>
                <span class="tabular-nums font-semibold">{{ formatCurrency(completedOrderDetails.baseItemsTotal) }}</span>
              </div>
              <div v-if="completedOrderDetails.discountAmount > 0" class="flex justify-between text-xs text-red-600 font-semibold mb-1.5">
                <span>Discount ({{ completedOrderDetails.discountType }})</span>
                <span class="tabular-nums">- {{ formatCurrency(completedOrderDetails.discountAmount) }}</span>
              </div>
              <div v-if="completedOrderDetails.discountIdNumber" class="flex justify-between text-[11px] text-gray-500 mb-1.5">
                <span>{{ completedOrderDetails.discountType === 'Senior' ? 'OSCA ID' : 'PWD ID' }}</span>
                <span class="font-mono font-bold text-[#7B5A50]">{{ completedOrderDetails.discountIdNumber }}</span>
              </div>
              <div class="flex justify-between items-center mb-2">
                <span class="text-xs font-bold text-gray-600 uppercase tracking-wide">Total Paid</span>
                <span class="text-xl font-black text-gray-900 tabular-nums">{{ formatCurrency(completedOrderDetails.total) }}</span>
              </div>
              <div class="flex justify-between items-center mb-2 text-xs text-gray-500">
                <span>Order Type</span>
                <span class="font-bold text-[#7B5A50]">{{ formatOrderType(completedOrderDetails.orderType) }}</span>
              </div>
              <div class="flex justify-between items-center mb-2 text-xs text-gray-500">
                <span>Payment Method</span>
                <span class="font-bold capitalize text-gray-800">{{ completedOrderDetails.paymentMethod }}</span>
              </div>
              <div class="flex justify-between items-center pt-2.5 border-t border-[#F0EBE3]">
                <span class="text-xs sm:text-sm font-bold text-gray-700">Change</span>
                <span class="text-xl font-black text-emerald-600 tabular-nums">{{ formatCurrency(completedOrderDetails.change) }}</span>
              </div>
            </div>
          </div>

          <div class="p-3.5 border-t border-[#EFECE6] flex gap-2 bg-white shrink-0 emil-stagger-4">
            <button @click="downloadCurrentReceipt" class="emil-btn-press flex-1 bg-white border border-[#D6C5B8] hover:bg-[#FBF7F2] text-[#2d201b] font-bold rounded-xl py-2.5 text-xs sm:text-sm transition-all flex items-center justify-center gap-1.5 shadow-2xs cursor-pointer">
              <Icon name="heroicons:arrow-down-tray" class="w-4 h-4 text-[#7B5A50]" /> Download
            </button>
            <button @click="printReceipt" class="emil-btn-press flex-1 bg-[#F3E5D4] hover:bg-[#E8D5BE] border border-[#C9AF96] text-[#2D201B] font-bold rounded-xl py-2.5 text-xs sm:text-sm transition-all flex items-center justify-center gap-1.5 shadow-xs cursor-pointer">
              <Icon name="heroicons:printer" class="w-4 h-4 text-[#7B5A50]" /> Print
            </button>
            <button @click="closeReceipt" class="emil-btn-press flex-1 bg-[#7B5A50] hover:bg-[#65463D] text-white font-bold rounded-xl py-2.5 text-xs sm:text-sm transition-all shadow-sm cursor-pointer">
              Next order
            </button>
          </div>

        </div>
      </div>
    </template>

    <div v-else class="flex-1 flex items-center justify-center p-6">
      <div class="max-w-sm text-center" role="alert">
        <h2 class="text-xl font-bold text-gray-800">The register could not start</h2>
        <p class="text-base text-gray-600 mt-1">{{ loadError || 'Something went wrong while loading.' }}</p>
        <button @click="loadDeviceData" class="mt-4 h-12 px-6 bg-[#7B5A50] hover:bg-[#65463D] text-white font-semibold rounded-md">Try again</button>
      </div>
    </div>
    </div>

    <!-- ── Z-READING PRINT TICKET (Only visible when printing) ── -->
    <div id="z-reading-print" class="hidden print:block font-mono text-black p-4 bg-white mx-auto w-full max-w-[80mm] text-base">
      <div class="text-center mb-4">
        <h2 class="text-2xl font-bold">{{ device?.cafe_name || 'BrewSpot POS' }}</h2>
        <p class="text-sm">{{ device?.branch_name }}</p>
        <p class="text-sm">{{ device?.name }}</p>
        <p class="text-sm mt-2 border-b border-black pb-2 border-dashed font-bold tracking-widest">Z-READING</p>
      </div>

      <div v-if="transactionsData" class="space-y-1 border-b border-black pb-4 border-dashed mb-4">
        <div class="flex justify-between">
          <span>Date:</span>
          <span>{{ new Date().toLocaleDateString() }}</span>
        </div>
        <div class="flex justify-between">
          <span>Time:</span>
          <span>{{ new Date().toLocaleTimeString() }}</span>
        </div>
        <div class="flex justify-between">
          <span>Cashier:</span>
          <span>{{ device?.active_staff?.firstname || 'Admin' }}</span>
        </div>
      </div>

      <div v-if="transactionsData" class="space-y-2 border-b border-black pb-4 border-dashed mb-4">
        <div class="flex justify-between">
          <span>GROSS SALES</span>
          <span>{{ formatCurrency(transactionsData.gross_total ?? transactionsData.today_total) }}</span>
        </div>
        <div class="flex justify-between">
          <span>VOIDS ({{ transactionsData.void_count ?? 0 }})</span>
          <span>-{{ formatCurrency(transactionsData.void_total ?? 0) }}</span>
        </div>
        <div class="flex justify-between font-bold text-lg border-t border-black border-dashed pt-1">
          <span>NET SALES</span>
          <span>{{ formatCurrency(transactionsData.today_total) }}</span>
        </div>
        <div class="flex justify-between">
          <span>Settled Transactions</span>
          <span>{{ transactionsData.today_count }}</span>
        </div>
      </div>
      
      <div class="text-center text-sm mt-8">
        <p>*** END OF REPORT ***</p>
      </div>
    </div>

    <!-- Hidden file input for discount ID photo upload -->
    <input
      ref="discountFileInputRef"
      type="file"
      accept="image/*"
      class="hidden"
      @change="onDiscountFileSelected"
    />

    <!-- Camera capture modal for PWD / Senior ID -->
    <PosCameraModal
      :show="isCameraModalOpen"
      :title="selectedDiscountType === 'PWD' ? 'Take PWD ID Photo' : 'Take Senior Citizen ID Photo'"
      @close="isCameraModalOpen = false"
      @captured="onDiscountPhotoCaptured"
    />

    <!-- Enlarged ID photo preview modal -->
    <div
      v-if="previewIdPhotoModalOpen && discountIdImage"
      class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
      @click.self="previewIdPhotoModalOpen = false"
    >
      <div class="relative max-w-lg w-full bg-white rounded-2xl overflow-hidden shadow-2xl p-4">
        <div class="flex items-center justify-between mb-3">
          <div class="flex items-center gap-2">
            <Icon name="heroicons:identification" class="w-5 h-5 text-[#7B5A50]" />
            <h3 class="font-bold text-sm text-[#2D201B]">
              {{ selectedDiscountType === 'PWD' ? 'PWD' : 'Senior Citizen' }} ID Verification Photo
            </h3>
          </div>
          <button
            type="button"
            @click="previewIdPhotoModalOpen = false"
            class="w-8 h-8 rounded-full hover:bg-gray-100 flex items-center justify-center text-gray-500 cursor-pointer"
          >
            <Icon name="heroicons:x-mark" class="w-5 h-5" />
          </button>
        </div>
        <div class="max-h-[70vh] rounded-xl overflow-hidden bg-black/5 flex items-center justify-center border border-gray-200">
          <img :src="discountIdImage" alt="ID Photo Full" class="w-full h-auto max-h-[70vh] object-contain" />
        </div>
        <div class="mt-3 flex justify-end">
          <button
            type="button"
            @click="previewIdPhotoModalOpen = false"
            class="px-4 py-2 bg-[#7B5A50] hover:bg-[#65463D] text-white text-xs font-bold rounded-lg transition-colors cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>

    <!-- ── CUSTOMER RECEIPT PRINT TICKET (Only visible when printing) ── -->
    <div id="receipt-print" class="hidden font-mono text-black p-4 bg-white mx-auto w-full max-w-[80mm] text-base" style="display: none;">
      <div class="text-center mb-4">
        <h2 class="text-2xl font-bold">{{ device?.cafe_name || 'BrewSpot POS' }}</h2>
        <p class="text-sm">{{ device?.branch_name }}</p>
        <p class="text-sm mt-1 border-b border-black pb-2 border-dashed">RECEIPT</p>
      </div>

      <div v-if="completedOrderDetails" class="space-y-1 border-b border-black pb-3 border-dashed mb-3 text-sm">
        <div class="flex justify-between">
          <span>Receipt No:</span>
          <span>{{ completedOrderDetails.receiptNumber }}</span>
        </div>
        <div class="flex justify-between">
          <span>Date:</span>
          <span>{{ completedOrderDetails.date }}</span>
        </div>
        <div class="flex justify-between">
          <span>Cashier:</span>
          <span>{{ completedOrderDetails.staff }}</span>
        </div>
        <div class="flex justify-between">
          <span>Order Type:</span>
          <span class="font-bold">{{ formatOrderType(completedOrderDetails.orderType) }}</span>
        </div>
      </div>

      <div v-if="completedOrderDetails" class="space-y-2 border-b border-black pb-3 border-dashed mb-3 text-sm">
        <div v-for="item in completedOrderDetails.items" :key="item.line_key" class="flex justify-between">
          <div class="flex flex-col">
            <span class="font-bold">{{ item.menu_name }}</span>
            <span v-if="lineDetails(item)" class="text-xs ml-2">{{ lineDetails(item) }}</span>
            <span class="text-xs ml-2">{{ item.quantity }} x {{ formatCurrency(getItemUnitPrice(item)) }}</span>
          </div>
          <span class="font-bold">{{ formatCurrency(getItemUnitPrice(item) * item.quantity) }}</span>
        </div>
      </div>

      <div v-if="completedOrderDetails" class="space-y-1 mb-6 text-sm">
        <div class="flex justify-between font-bold">
          <span>Subtotal</span>
          <span>{{ formatCurrency(completedOrderDetails.subtotal) }}</span>
        </div>
        
        <div v-if="completedOrderDetails.discountAmount > 0" class="flex justify-between">
          <span>Discount ({{ completedOrderDetails.discountType }})</span>
          <span>- {{ formatCurrency(completedOrderDetails.discountAmount) }}</span>
        </div>
        
        <div class="flex justify-between font-bold text-lg border-t border-black pt-1 mt-1 border-dashed">
          <span>TOTAL</span>
          <span>{{ formatCurrency(completedOrderDetails.total) }}</span>
        </div>
        <div class="flex justify-between">
          <span>Payment ({{ completedOrderDetails.paymentMethod }})</span>
          <span>{{ formatCurrency(completedOrderDetails.total + completedOrderDetails.change) }}</span>
        </div>
        <div class="flex justify-between">
          <span>Change</span>
          <span>{{ formatCurrency(completedOrderDetails.change) }}</span>
        </div>
      </div>
      
      <div class="text-center text-sm mt-8">
        <p>Thank you for your purchase!</p>
        <p>Please come again.</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
button:focus-visible,
select:focus-visible,
[role='radio']:focus-visible {
  outline: 2px solid #7B5A50;
  outline-offset: 2px;
}
/* Catalog scrollbar: thin, warm, quiet until you hover or scroll */
.soft-scroll { scrollbar-gutter: stable; }
/* Firefox (no ::-webkit-scrollbar): standard thin scrollbar */
@supports not selector(::-webkit-scrollbar) {
  .soft-scroll {
    scrollbar-width: thin;
    scrollbar-color: transparent transparent;
  }
  .soft-scroll:hover,
  .soft-scroll:focus-within { scrollbar-color: #D9C3A5 transparent; }
}
.soft-scroll::-webkit-scrollbar { width: 6px; }
.soft-scroll::-webkit-scrollbar-track { background: transparent; }
.soft-scroll::-webkit-scrollbar-button { display: none; height: 0; }
.soft-scroll::-webkit-scrollbar-thumb {
  background: transparent;
  border-radius: 999px;
}
.soft-scroll:hover::-webkit-scrollbar-thumb { background: #D9C3A5; }
.soft-scroll::-webkit-scrollbar-thumb:hover { background: #B4846C; }

/* Category rows: fade the edge where more items are hidden */
.row-fade::before,
.row-fade::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 8px;
  width: 40px;
  z-index: 1;
  pointer-events: none;
  opacity: 0;
  transition: opacity 200ms ease;
}
.row-fade::before { left: -4px; background: linear-gradient(to right, #F5F6F8, rgba(245, 246, 248, 0)); }
.row-fade::after { right: -4px; background: linear-gradient(to left, #F5F6F8, rgba(245, 246, 248, 0)); }
.row-fade.fade-start::before,
.row-fade.fade-end::after { opacity: 1; }

.cat-row {
  scroll-snap-type: x proximity;
  scroll-padding-inline: 4px; /* matches px-1, so the first card rests at scrollLeft 0 */
  overscroll-behavior-x: contain;
  cursor: grab;
}
.cat-row.is-dragging {
  cursor: grabbing;
  scroll-snap-type: none;
  user-select: none;
}
.cat-row.is-dragging > * { pointer-events: none; }
.row-arrow { transition: background-color 160ms ease, transform 140ms cubic-bezier(0.23, 1, 0.32, 1), opacity 160ms ease; }
.row-arrow:not(:disabled):hover { background: #FDF8F3; }
.row-arrow:not(:disabled):active { transform: scale(0.94); }

.hide-scrollbar {
  scrollbar-width: none;
}
.hide-scrollbar::-webkit-scrollbar {
  display: none;
}
.modal-pop {
  animation: modal-pop 160ms cubic-bezier(0.22, 1, 0.36, 1);
}
@keyframes modal-pop {
  from { opacity: 0; transform: scale(0.97); }
  to { opacity: 1; transform: none; }
}


.emil-modal-enter {
  transform-origin: center;
  animation: emil-modal-pop 250ms cubic-bezier(0.23, 1, 0.32, 1) forwards;
}
@keyframes emil-modal-pop {
  0% {
    opacity: 0;
    transform: scale(0.95) translateY(6px);
  }
  100% {
    opacity: 1;
    transform: scale(1) translateY(0);
  }
}

/* Checkmark badge: spring pop with physical overshoot */
.emil-check-badge {
  transform-origin: center;
  animation: emil-badge-pop 440ms cubic-bezier(0.34, 1.56, 0.64, 1) both;
}
@keyframes emil-badge-pop {
  0% {
    opacity: 0;
    transform: scale(0.6);
  }
  65% {
    opacity: 1;
    transform: scale(1.1);
  }
  100% {
    opacity: 1;
    transform: scale(1);
  }
}

/* Check icon spring pop */
.emil-check-icon {
  transform-origin: center;
  animation: emil-icon-spring 420ms cubic-bezier(0.34, 1.56, 0.64, 1) 100ms both;
}
@keyframes emil-icon-spring {
  0% {
    opacity: 0;
    transform: scale(0.4);
  }
  65% {
    opacity: 1;
    transform: scale(1.15);
  }
  100% {
    opacity: 1;
    transform: scale(1);
  }
}

/* Checkmark SVG stroke draw: draws complete Heroicons check cleanly */
.emil-check-path {
  stroke-dasharray: 40;
  stroke-dashoffset: 0;
  animation: emil-check-draw 380ms cubic-bezier(0.65, 0, 0.35, 1) 120ms both;
}
@keyframes emil-check-draw {
  0% {
    stroke-dashoffset: 40;
  }
  100% {
    stroke-dashoffset: 0;
  }
}

/* Content Stagger (30-80ms intervals) */
.emil-stagger-1 {
  animation: emil-stagger-fade 240ms cubic-bezier(0.23, 1, 0.32, 1) 150ms both;
}
.emil-stagger-2 {
  animation: emil-stagger-fade 240ms cubic-bezier(0.23, 1, 0.32, 1) 210ms both;
}
.emil-stagger-3 {
  animation: emil-stagger-fade 260ms cubic-bezier(0.23, 1, 0.32, 1) 270ms both;
}
.emil-stagger-4 {
  animation: emil-stagger-fade 260ms cubic-bezier(0.23, 1, 0.32, 1) 330ms both;
}
@keyframes emil-stagger-fade {
  0% {
    opacity: 0;
    transform: translateY(6px);
  }
  100% {
    opacity: 1;
    transform: translateY(0);
  }
}

/* Button tactile press feedback */
.emil-btn-press {
  transition: transform 160ms cubic-bezier(0.23, 1, 0.32, 1), background-color 160ms cubic-bezier(0.23, 1, 0.32, 1);
}
.emil-btn-press:active {
  transform: scale(0.97);
}

@media (prefers-reduced-motion: reduce) {
  .modal-pop,
  .emil-modal-enter,
  .emil-check-badge,
  .emil-check-icon,
  .emil-check-path,
  .emil-stagger-1,
  .emil-stagger-2,
  .emil-stagger-3,
  .emil-stagger-4 {
    animation: none !important;
    transform: none !important;
    opacity: 1 !important;
    stroke-dashoffset: 0 !important;
  }
  .emil-btn-press {
    transition: none !important;
  }
  .list-enter-active, .list-leave-active { transition: none; }
}
.list-enter-active,
.list-leave-active {
  transition: all 0.3s ease;
}
.list-enter-from,
.list-leave-to {
  opacity: 0;
  transform: translateX(30px);
}

/* Menu card description: fades up over the card text on hover. */
.desc-overlay {
  transition: opacity 200ms cubic-bezier(0.23, 1, 0.32, 1), transform 200ms cubic-bezier(0.23, 1, 0.32, 1);
  scrollbar-width: thin;
  scrollbar-color: #e3cfb4 transparent;
}
@media (prefers-reduced-motion: reduce) {
  .desc-overlay {
    transition: opacity 120ms linear;
    transform: none !important;
  }
}
</style>
