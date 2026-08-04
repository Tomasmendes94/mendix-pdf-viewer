import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ValueStatus } from "mendix";
import { Box, BoxIndex } from "./useBoxes";
import { PDFViewerContainerProps } from "../../typings/PDFViewerProps";
import { normalizeId } from "../utils/ids";
import { warnOnce } from "../utils/logger";

// Editable-attribute types from the generated props, so we never import Big.
type IdEditable = PDFViewerContainerProps["currentIdAttribute"];
type BoolEditable = PDFViewerContainerProps["shouldNavigateAttribute"];

export interface BoxNavigation {
    /** Currently active group's primary id, or undefined before any navigation. */
    activeGroupId: string | undefined;
    /** Focus target key, or undefined (undefined = flash the set but focus nothing). */
    focusKey: string | undefined;
    /**
     * Bumped on every navigation, even to the same group. Consumers use it to
     * re-trigger the flash animation and re-run the scroll/focus effect.
     */
    token: number;
    /** 0-based position of the active group within groupOrder, or -1 if none. */
    index: number;
    /** Number of primary-id groups. */
    total: number;
    /** The boxes of the active group in document order, or undefined. */
    activeGroup: Box[] | undefined;
    canPrev: boolean;
    canNext: boolean;
    goPrev(): void;
    goNext(): void;
    clear(): void;
}

export interface UseBoxNavigationOptions {
    wrapAround: boolean;
    /** 0 = keep the active set until replaced; >0 = clear it after this many ms. */
    activeTimeoutMs: number;
    /** Write the current id back to the external attribute when the user navigates internally. */
    syncCurrentIdOnInternalNavigation: boolean;
    /** Re-focus the group named by currentId whenever the box index refreshes (and on first load). */
    focusCurrentIdOnRefresh: boolean;
    currentId: IdEditable;
    shouldNavigate: BoolEditable;
    /** Fire the On box navigated action. */
    fireNavigated: () => void;
    /** Fire the On navigation failed action. */
    fireFailed: () => void;
}

interface NavState {
    activeGroupId: string | undefined;
    focusKey: string | undefined;
    token: number;
}

const INITIAL: NavState = { activeGroupId: undefined, focusKey: undefined, token: 0 };

/**
 * Owns "which highlight is active" for both internal navigation (arrows) and
 * external control (currentId / shouldNavigate).
 *
 * The active set is every box sharing the group's primary id, and they all get
 * the same treatment. The focus target — always the first member in document
 * order — is the one box that is additionally scrolled into view and focused.
 */
export function useBoxNavigation(index: BoxIndex, options: UseBoxNavigationOptions): BoxNavigation {
    const {
        wrapAround,
        activeTimeoutMs,
        syncCurrentIdOnInternalNavigation,
        focusCurrentIdOnRefresh,
        currentId,
        shouldNavigate,
        fireNavigated,
        fireFailed
    } = options;

    const [state, setState] = useState<NavState>(INITIAL);
    const { groupOrder, groups } = index;
    const total = groupOrder.length;

    // If the active group disappears (data changed), forget it.
    const activeExists = state.activeGroupId !== undefined && groups.has(state.activeGroupId);
    const activeGroupId = activeExists ? state.activeGroupId : undefined;
    const currentIndex = activeGroupId !== undefined ? groupOrder.indexOf(activeGroupId) : -1;
    const activeGroup = activeGroupId !== undefined ? groups.get(activeGroupId) : undefined;

    // Last external primary id we handled. See the loop-guard comment in the effect.
    const lastHandledRef = useRef<string | undefined>(undefined);
    // A request that arrived while the boxes datasource was still loading.
    const pendingRef = useRef<string | undefined>(undefined);
    // Latest external primary id, so the refresh effect can read it without
    // re-firing every time currentId changes (it acts only on a real refresh).
    const extPrimaryRef = useRef<string | undefined>(undefined);

    // --- Low-level state mutation shared by internal + external navigation. ---

    const applyNavigation = useCallback((groupId: string, focusBox: Box | undefined) => {
        setState(prev => ({ activeGroupId: groupId, focusKey: focusBox?.key, token: prev.token + 1 }));
    }, []);

    const clear = useCallback(() => {
        setState(prev => (prev.activeGroupId === undefined ? prev : { ...INITIAL, token: prev.token + 1 }));
    }, []);

    // --- Write-back helper ---

    // Write the current id back to the external attribute using the box's NATIVE
    // (typed) value, so an Integer attribute stays Integer, etc.
    const writeIdsBack = useCallback(
        (box: Box) => {
            if (currentId && currentId.status === ValueStatus.Available && !currentId.readOnly) {
                currentId.setValue(box.primaryIdNative);
            }
            // Treat our own write-back as already handled, so the external effect
            // does not mistake it for a fresh request if the flag is stuck true.
            lastHandledRef.current = box.primaryId;
        },
        [currentId]
    );

    const resetFlag = useCallback(() => {
        const sn = shouldNavigate;
        if (!sn) {
            return;
        }
        if (sn.readOnly) {
            warnOnce(
                "shouldnav-readonly",
                "shouldNavigate attribute is read-only; navigation performed but the flag was left true."
            );
            return;
        }
        if (sn.status === ValueStatus.Available) {
            sn.setValue(false);
        }
    }, [shouldNavigate]);

    // --- Internal navigation ---

    const goToIndex = useCallback(
        (i: number) => {
            if (i < 0 || i >= groupOrder.length) {
                return;
            }
            const groupId = groupOrder[i];
            const group = groups.get(groupId);
            if (!group || group.length === 0) {
                return;
            }
            const focusBox = group[0];
            applyNavigation(groupId, focusBox);
            if (syncCurrentIdOnInternalNavigation) {
                writeIdsBack(focusBox);
            }
            fireNavigated();
        },
        [groupOrder, groups, applyNavigation, syncCurrentIdOnInternalNavigation, writeIdsBack, fireNavigated]
    );

    const goNext = useCallback(() => {
        if (total === 0) {
            return;
        }
        if (currentIndex < 0) {
            goToIndex(0);
            return;
        }
        const next = currentIndex + 1;
        if (next >= total) {
            if (wrapAround) {
                goToIndex(0);
            }
            return;
        }
        goToIndex(next);
    }, [currentIndex, total, wrapAround, goToIndex]);

    const goPrev = useCallback(() => {
        if (total === 0) {
            return;
        }
        if (currentIndex < 0) {
            goToIndex(total - 1);
            return;
        }
        const prev = currentIndex - 1;
        if (prev < 0) {
            if (wrapAround) {
                goToIndex(total - 1);
            }
            return;
        }
        goToIndex(prev);
    }, [currentIndex, total, wrapAround, goToIndex]);

    // --- External control (section 7) ---

    const handleExternalRequest = useCallback(
        (primary: string | undefined) => {
            const group = primary !== undefined ? groups.get(primary) : undefined;

            // Primary id matches nothing: no active set, no focus. Fail + reset.
            if (primary === undefined || !group || group.length === 0) {
                clear();
                fireFailed();
                resetFlag();
                return;
            }

            // Flash the whole set and focus its first member in document order.
            applyNavigation(primary, group[0]);
            fireNavigated();
            resetFlag();
        },
        [groups, clear, applyNavigation, fireNavigated, fireFailed, resetFlag]
    );

    // Derive stable primitives so the effect only reacts to real changes.
    const flagReady = shouldNavigate?.status === ValueStatus.Available;
    const flagOn = flagReady && shouldNavigate?.value === true;
    const primaryReady = currentId?.status === ValueStatus.Available;
    const extPrimary = primaryReady ? normalizeId(currentId?.value) : undefined;
    const boxStatus = index.status;

    useEffect(() => {
        if (!flagOn) {
            // The flag is false/unavailable. Reset the guard so the next true
            // request is treated as fresh, even if its id is identical.
            lastHandledRef.current = undefined;
            pendingRef.current = undefined;
            return;
        }
        if (!primaryReady) {
            return; // primary attribute not ready yet
        }

        // LOOP GUARD — DO NOT REMOVE. Step 4 of the contract calls
        // shouldNavigate.setValue(false); that write re-renders and re-runs this
        // effect. Without remembering the last handled primary id we would
        // process the same request forever. Re-navigating to the same id still
        // works: the flag first goes false, which resets the guard above.
        if (lastHandledRef.current === extPrimary) {
            return;
        }

        // Boxes not ready: queue the request and wait. Don't mark it handled and
        // don't reset the flag — this effect re-runs when boxStatus flips to
        // available and the queued request is drained then.
        if (boxStatus === "loading") {
            pendingRef.current = extPrimary;
            return;
        }

        const queued = pendingRef.current;
        pendingRef.current = undefined;
        lastHandledRef.current = extPrimary;
        handleExternalRequest(queued !== undefined ? queued : extPrimary);
    }, [flagOn, primaryReady, extPrimary, boxStatus, handleExternalRequest]);

    // Keep the ref current. Declared before the refresh effect so, when both
    // extPrimary and the index change in one commit, the ref is fresh first.
    useEffect(() => {
        extPrimaryRef.current = extPrimary;
    }, [extPrimary]);

    // Focus the current id whenever the box index refreshes (and on first load).
    // `groups` only gets a fresh identity when the boxes datasource actually
    // changes (useBoxes memoises it), so this fires on refresh — not on unrelated
    // re-renders like zoom/rotate. It is intentionally silent: no fireNavigated,
    // and it never touches the shouldNavigate flag or its loop guard.
    useEffect(() => {
        if (!focusCurrentIdOnRefresh || boxStatus !== "available") {
            return;
        }
        const primary = extPrimaryRef.current;
        if (primary === undefined) {
            return;
        }
        const group = groups.get(primary);
        if (group && group.length > 0) {
            applyNavigation(primary, group[0]);
        }
    }, [groups, boxStatus, focusCurrentIdOnRefresh, applyNavigation]);

    // Optional auto-clear of the active set after a timeout.
    useEffect(() => {
        if (activeTimeoutMs <= 0 || activeGroupId === undefined) {
            return;
        }
        const handle = setTimeout(clear, activeTimeoutMs);
        return () => clearTimeout(handle);
        // token changes on every navigation, restarting the timer.
    }, [activeGroupId, state.token, activeTimeoutMs, clear]);

    const canPrev = total > 0 && (wrapAround || currentIndex > 0 || currentIndex === -1);
    const canNext = total > 0 && (wrapAround || currentIndex < total - 1);

    return useMemo(
        () => ({
            activeGroupId,
            focusKey: activeGroupId !== undefined ? state.focusKey : undefined,
            token: state.token,
            index: currentIndex,
            total,
            activeGroup,
            canPrev,
            canNext,
            goPrev,
            goNext,
            clear
        }),
        [
            activeGroupId,
            state.focusKey,
            state.token,
            currentIndex,
            total,
            activeGroup,
            canPrev,
            canNext,
            goPrev,
            goNext,
            clear
        ]
    );
}
