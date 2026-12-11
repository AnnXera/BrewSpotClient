import { BaseService } from './BaseService'
import type { $Fetch } from 'nitropack'

export interface PosDevice {
    uuid: string
    name: string
    branch_uuid: string
    registered_at: string
}

/** The register only works during the cafe's opening hours. Times are ISO strings. */
export interface PosHoursStatus {
    is_open: boolean
    closes_at: string | null // null while open 24/7
    opens_at: string | null  // null while open, or when no opening is coming up
}

export interface SetupBranch {
    uuid: string
    branch_name: string
    address: string
}

export interface LockScreenStaff {
    uuid: string
    firstname: string
    lastname: string
    role: string
    pin_set: boolean
    pin_locked: boolean
    pin_must_change: boolean
}

export type PosOrderType = 'dine_in' | 'take_out' | 'delivery'

export interface PosTransactionDetail {
    uuid: string
    receipt_number: string
    cafe_name?: string | null
    branch_name?: string | null
    branch_address?: string | null
    created_at: string
    staff_name: string
    status: string
    order_type?: PosOrderType | string | null
    walk_in_note?: string | null
    subtotal: number
    discount_type: string | null
    discount_amount: number
    discount_id_number?: string | null
    discount_id_image?: string | null
    total_amount: number
    refunded_amount?: number // running money refunded, item by item
    payment: { method: string; reference_number: string | null; amount_tendered: number; change: number } | null
    items: {
        uuid: string
        menu_name: string
        size_name: string | null
        temperature: string | null // hot or iced, on items sold both ways
        quantity: number
        refunded_quantity?: number // how many of the line were refunded already
        unit_price: number
        line_total: number
        addons: { name: string; quantity: number; price: number }[]
    }[]
}

export type SpoilageReason = 'expired' | 'dropped' | 'wrong_order' | 'quality' | 'end_of_day' | 'other'

// One spoiled-servings entry, logged on a register. Voided entries stay listed but no longer count.
export interface SpoilageLog {
    uuid: string
    serving_uuid: string | null
    menu_item: { uuid: string; menu_name: string } | null
    size_name: string | null
    quantity: number
    unit_value: number | null // price per serving kept when logged (size price, else base price)
    reason: SpoilageReason | null
    logged_by: string | null
    approved_by?: string | null // manager or owner who approved it with their PIN
    device_name: string | null
    voided_at: string | null
    voided_by: string | null
    created_at: string
}

export interface SpoilageList {
    success: boolean
    date: string
    total: number // servings, voided entries left out
    reasons: SpoilageReason[]
    logs: SpoilageLog[]
}

export const spoilageReasonLabels: Record<SpoilageReason, string> = {
    expired: 'Expired',
    dropped: 'Dropped or spilled',
    wrong_order: 'Wrong order',
    quality: 'Quality issue',
    end_of_day: 'Leftover at closing',
    other: 'Other',
}

// "2x Large Spanish Latte"
export function spoilageItemLabel(log: SpoilageLog) {
    return [log.size_name, log.menu_item?.menu_name ?? 'Removed item'].filter(Boolean).join(' ')
}

// A register as listed on a branch's details page (revoked registers are left out).
export interface BranchPosDevice {
    uuid: string
    name: string
    branch_uuid: string | null
    registered_by: string | null
    active_staff: { uuid: string; firstname: string; name: string } | null // signed in on it now
    active_since: string | null
    last_used_at: string | null
    created_at: string | null
}

export interface CashDrawerTotals {
    cash_sales: number
    cash_sales_count: number
    card_sales: number // after refunds and voids; never in the drawer
    ewallet_sales: number
    other_sales: number
    cash_in: number
    cash_out: number
    refunds: number // cash handed back for refunds and voids
}

export type CashCloseReason = 'handover' | 'end_of_day'

export interface CashDrawerSummary {
    uuid: string
    status: 'open' | 'closed'
    device_name: string | null
    opened_at: string | null
    opened_by: string | null
    opening_float: number
    totals: CashDrawerTotals
    expected_cash: number // starting cash + cash sales + cash in - cash out - refunds
    closed_at: string | null
    closed_by: string | null
    close_reason: CashCloseReason | null
    counted_cash: number | null
    variance: number | null // counted - expected: negative is short, positive is over
    approved_by: string | null
    close_note: string | null
    is_today?: boolean | null
}

export interface CashMovementRow {
    uuid: string
    type: 'cash_in' | 'cash_out' | 'refund'
    amount: number
    reason: string | null
    by: string | null
    approved_by: string | null
    receipt_number: string | null
    created_at: string | null
}

export interface CashDrawerReport extends CashDrawerSummary {
    denominations: Record<string, number> | null
    movements: CashMovementRow[]
}

export interface CashDrawerCounter {
    uuid: string
    firstname: string
    lastname: string
    role: string
}

// What the register shows: no drawer (closed), the drawer (open), or another cashier's drawer to count (handover).
export interface CashDrawerState {
    status: 'closed' | 'open' | 'handover'
    count_on_handover: boolean
    variance_limit: number
    suggested_float: number | null
    session: CashDrawerSummary | null
    counters: CashDrawerCounter[] // after hours only: who can count
}

export interface CashCountPayload {
    counted_cash: number
    close_reason?: CashCloseReason
    denominations?: Record<string, number>
    note?: string
    manager_uuid?: string
    manager_pin?: string
    staff_uuid?: string // after hours, nobody is signed in
    staff_pin?: string
}

export interface CashDrawerSettings {
    count_on_handover: boolean
    variance_limit: number
}

// Owner dashboard: cash across every branch. "today" figures run from midnight to now.
export interface OwnerCashTotals {
    cash_on_hand: number // what all open drawers should hold now
    open_drawers: number
    stale_drawers: number // left open from an earlier day
    counts_today: number
    counted_today: number
    short_today: number
    over_today: number
    cash_in_today: number
    cash_out_today: number
    refunds_today: number
}

export interface OwnerCashBranch extends Omit<OwnerCashTotals, 'open_drawers'> {
    uuid: string
    name: string
    branch_type: string
    open_drawers: { uuid: string; device_name: string | null; opened_by: string | null; opened_at: string | null; expected_cash: number; is_today: boolean }[]
}

export interface OwnerCashSummary {
    success: boolean
    generated_at: string
    totals: OwnerCashTotals
    branches: OwnerCashBranch[]
}

export class PosService extends BaseService {
    // ── Branch registers (Owner/Manager auth_token, `pos_system` plan feature) ───

    listBranchDevices(scope: 'owner' | 'manager', branchUuid: string) {
        return this.get<{ success: boolean; devices: BranchPosDevice[] }>(`/${scope}/branches/${branchUuid}/pos-devices`)
    }

    // Revokes the register's token; the device must be set up again before it can take orders.
    removeBranchDevice(scope: 'owner' | 'manager', branchUuid: string, deviceUuid: string) {
        return this.delete<{ success: boolean; message: string }>(`/${scope}/branches/${branchUuid}/pos-devices/${deviceUuid}`)
    }

    // ── Branch cash drawers (Owner/Manager auth_token) ───────────────────────────

    // Owner only, all branches.
    getOwnerCashSummary() {
        return this.get<OwnerCashSummary>('/owner/cash-drawers/summary')
    }

    // One branch, same shape as the owner summary.
    getBranchCashToday(scope: 'owner' | 'manager', branchUuid: string) {
        return this.get<OwnerCashSummary>(`/${scope}/branches/${branchUuid}/cash-drawers/today`)
    }

    listCashDrawers(scope: 'owner' | 'manager', branchUuid: string, params: { from?: string; to?: string; status?: 'open' | 'closed'; page?: number; per_page?: number } = {}) {
        return this.get<{ success: boolean; settings: CashDrawerSettings; sessions: CashDrawerSummary[]; meta: { current_page: number; last_page: number; per_page: number; total: number } }>(
            `/${scope}/branches/${branchUuid}/cash-drawers`, params,
        )
    }

    getCashDrawerReport(scope: 'owner' | 'manager', branchUuid: string, sessionUuid: string) {
        return this.get<{ success: boolean; session: CashDrawerReport }>(`/${scope}/branches/${branchUuid}/cash-drawers/${sessionUuid}`)
    }

    updateCashDrawerSettings(scope: 'owner' | 'manager', branchUuid: string, countOnHandover: boolean) {
        return this.put<{ success: boolean; message: string; settings: CashDrawerSettings }>(`/${scope}/branches/${branchUuid}/cash-drawers/settings`, { count_on_handover: countOnHandover })
    }

    // ── Setup API (Uses Owner/Manager auth_token) ────────────────────────────────

    getSetupBranches() {
        return this.get<{ success: boolean; branches: SetupBranch[] }>('/pos/setup/branches')
    }

    registerDevice(branchUuid: string, name: string) {
        return this.post<{ success: boolean; device_token: string; message: string }>('/pos/setup', { branch_uuid: branchUuid, name })
    }
}

export class DevicePosService extends BaseService {
    // ── POS Device API (Uses POS device_token) ──────────────────────────────────

    getCurrentDevice() {
        return this.get<{ success: boolean; device: PosDevice; hours?: PosHoursStatus }>('/pos/device')
    }

    unregisterDevice() {
        return this.delete<{ success: boolean; message: string }>('/pos/device')
    }

    getLockScreenStaff() {
        return this.get<{ success: boolean; staff: LockScreenStaff[] }>('/pos/device/staff')
    }

    unlock(userUuid: string, pin: string) {
        return this.post<{ success: boolean; message: string; must_change_pin?: boolean; staff?: any }>('/pos/device/staff/' + userUuid + '/unlock', { pin })
    }

    changePinAndUnlock(userUuid: string, currentPin: string, newPin: string) {
        return this.post<{ success: boolean; message: string; staff?: any }>('/pos/device/staff/' + userUuid + '/change-pin', { current_pin: currentPin, new_pin: newPin })
    }

    lock() {
        return this.post<{ success: boolean; message: string }>('/pos/device/lock', {})
    }

    getMenu() {
        return this.get<{ success: boolean; categories: any[]; items: any[] }>('/pos/device/menu')
    }

    getTransactions() {
        return this.get<{ success: boolean; today_total: number; today_count: number; gross_total: number; void_count: number; void_total: number; month_total: number; transactions: any[] }>('/pos/device/transactions')
    }

    getTransaction(transactionUuid: string) {
        return this.get<{ success: boolean; transaction: PosTransactionDetail }>('/pos/device/transactions/' + transactionUuid)
    }

    getSpoilage() {
        return this.get<SpoilageList>('/pos/device/spoilage')
    }

    // sizeUuid is required for items that come in sizes, and must be null otherwise.
    // A manager or the owner approves the entry with their PIN.
    logSpoilage(menuItemUuid: string, sizeUuid: string | null, quantity: number, reason: SpoilageReason, managerUuid: string, pin: string) {
        return this.post<{ success: boolean; message: string; log: SpoilageLog }>('/pos/device/spoilage', {
            menu_item_uuid: menuItemUuid,
            size_uuid: sizeUuid,
            quantity,
            reason,
            manager_uuid: managerUuid,
            pin,
        })
    }

    checkout(
        items: any[],
        paymentMethod: string,
        amountTendered: number,
        referenceNumber?: string,
        discountType?: string,
        discountAmount?: number,
        orderType: PosOrderType = 'dine_in',
        discountIdNumber?: string,
        discountIdImage?: string
    ) {
        return this.post<{ success: boolean; message: string; transaction_uuid: string; receipt_number?: string; order_type?: PosOrderType }>('/pos/device/checkout', {
            items,
            payment_method: paymentMethod,
            amount_tendered: amountTendered,
            reference_number: referenceNumber,
            discount_type: discountType,
            discount_amount: discountAmount,
            order_type: orderType,
            discount_id_number: discountIdNumber,
            discount_id_image: discountIdImage,
        })
    }

    getApprovingManagers() {
        return this.get<{ success: boolean; managers: { uuid: string; name: string; role: string; has_pin: boolean; is_locked: boolean }[] }>('/pos/device/approving-managers')
    }

    // restock: the order was never made, so its servings go back on sale; otherwise they count as refunded (still used up).
    // items: which lines and how many; left out, everything not refunded yet.
    refundTransaction(transactionUuid: string, managerUuid: string, pin: string, reason?: string, restock = false, items?: { uuid: string; quantity: number }[]) {
        return this.post<{ success: boolean; message: string; refunded_amount?: number; transaction?: PosTransactionDetail }>('/pos/device/transactions/' + transactionUuid + '/refund', {
            manager_uuid: managerUuid,
            pin,
            reason,
            restock,
            ...(items ? { items } : {}),
        })
    }

    // void a transaction completely: cancels the sale and restores servings to inventory.
    voidTransaction(transactionUuid: string, managerUuid: string, pin: string, reason?: string) {
        return this.post<{ success: boolean; message: string; transaction?: PosTransactionDetail }>('/pos/device/transactions/' + transactionUuid + '/void', {
            manager_uuid: managerUuid,
            pin,
            reason,
        })
    }

    // ── Cash drawer (device token) ──────────────────────────────

    getCashDrawer() {
        return this.get<{ success: boolean; drawer: CashDrawerState }>('/pos/device/cash-drawer')
    }

    openCashDrawer(openingFloat: number) {
        return this.post<{ success: boolean; message: string; drawer: CashDrawerState }>('/pos/device/cash-drawer/open', { opening_float: openingFloat })
    }

    // Blind count. Over the limit the server answers 422 with requires_approval and the difference; send again with a manager.
    closeCashDrawer(payload: CashCountPayload) {
        return this.post<{ success: boolean; message: string; report: CashDrawerReport; drawer: CashDrawerState }>('/pos/device/cash-drawer/close', payload)
    }

    takeOverCashDrawer(payload: CashCountPayload) {
        return this.post<{ success: boolean; message: string; report: CashDrawerReport; drawer: CashDrawerState }>('/pos/device/cash-drawer/take-over', payload)
    }

    // Cash out needs a manager.
    addCashMovement(type: 'cash_in' | 'cash_out', amount: number, reason: string, managerUuid?: string, managerPin?: string) {
        return this.post<{ success: boolean; message: string; drawer: CashDrawerState }>('/pos/device/cash-drawer/movements', {
            type,
            amount,
            reason,
            ...(managerUuid ? { manager_uuid: managerUuid, manager_pin: managerPin } : {}),
        })
    }

    getFloorPlan() {
        return this.get<{ success: boolean; floor_plan: any; floor_plans: any[] }>('/pos/device/floor-plan')
    }

    updateTableStatus(tableUuid: string, status: string) {
        return this.patch<{ success: boolean; message: string; table: any }>('/pos/device/tables/' + tableUuid + '/status', { status })
    }

    // A full service day fits one page (the server caps per_page at 100).
    getReservations(date?: string, perPage = 100) {
        return this.get<{ success: boolean; reservations: { data: any[]; current_page: number; last_page: number; total: number } }>(
            '/pos/device/reservations',
            { per_page: perPage, ...(date ? { date } : {}) },
        )
    }

    updateReservationStatus(reservationUuid: string, status: string) {
        return this.patch<{ success: boolean; message: string; reservation: any }>('/pos/device/reservations/' + reservationUuid + '/status', { status })
    }
}
