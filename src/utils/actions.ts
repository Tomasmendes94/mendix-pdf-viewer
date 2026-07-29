import { ActionValue } from "mendix";

/** Execute a Mendix action property if it is set and currently executable. */
export function executeAction(action?: ActionValue): void {
    if (action && action.canExecute && !action.isExecuting) {
        action.execute();
    }
}
