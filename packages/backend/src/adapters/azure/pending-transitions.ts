// The Azure VMs that a VM Operation is moving through its requests (administration design.md,
// design choice 16; Req 2.17). The Azure Force_Power_Off and Suspend entries mark a VM here before
// their first request and unmark it when their last request ends, and the VM reader and the
// client's `readOne` report the Pending Power_State for every marked VM, so that the VM shows
// Pending between the two requests of Force_Power_Off, when ARM reports it stopped.
//
// The VMs are keyed by their ARM resource identifier in lower case, because ARM compares resource
// identifiers without case. The identifier names the subscription, so one set serves every Azure
// Cloud_Connection. Each mark is counted, so that two Operations on one VM that overlap leave it
// Pending until both end.

/** The Azure VMs with a VM Operation between its requests. */
export class AzurePendingTransitions {
  readonly #marks = new Map<string, number>();

  /** Marks the VM until the matching `end`. */
  begin(vmId: string): void {
    const key = vmId.toLowerCase();
    this.#marks.set(key, (this.#marks.get(key) ?? 0) + 1);
  }

  /** Ends one mark of the VM. */
  end(vmId: string): void {
    const key = vmId.toLowerCase();
    const count = this.#marks.get(key) ?? 0;
    if (count <= 1) {
      this.#marks.delete(key);
    } else {
      this.#marks.set(key, count - 1);
    }
  }

  /** Whether a VM Operation is between the requests of the VM. */
  has(vmId: string): boolean {
    return this.#marks.has(vmId.toLowerCase());
  }
}

/** The set that the Azure entries, the VM reader, and `AzureClient` share by default. */
export const AZURE_PENDING_TRANSITIONS = new AzurePendingTransitions();
