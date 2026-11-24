export type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

/**
 * Circuit breaker por seguradora. Abre após `failureThreshold` falhas transitórias seguidas,
 * recusa chamadas por `cooldownMs`, depois deixa passar UMA chamada de teste (HALF_OPEN).
 * Estado em memória do processo: com N workers cada um tem o seu circuito, o que só atrasa
 * a abertura — não deixa de proteger a seguradora.
 */
export class CircuitBreaker {
  private state: CircuitState = "CLOSED";
  private failures = 0;
  private openedAt = 0;
  private probeInFlight = false;

  constructor(
    private readonly failureThreshold = 5,
    private readonly cooldownMs = 30_000,
    private readonly now: () => number = Date.now,
  ) {}

  get current(): CircuitState {
    if (this.state === "OPEN" && this.now() - this.openedAt >= this.cooldownMs) this.state = "HALF_OPEN";
    return this.state;
  }

  /** true se a chamada pode seguir. Em HALF_OPEN libera só uma chamada por vez. */
  tryAcquire(): boolean {
    const s = this.current;
    if (s === "CLOSED") return true;
    if (s === "HALF_OPEN" && !this.probeInFlight) {
      this.probeInFlight = true;
      return true;
    }
    return false;
  }

  onSuccess() {
    this.state = "CLOSED";
    this.failures = 0;
    this.probeInFlight = false;
  }

  onFailure() {
    this.probeInFlight = false;
    if (this.state === "HALF_OPEN" || ++this.failures >= this.failureThreshold) {
      this.state = "OPEN";
      this.openedAt = this.now();
      this.failures = 0;
    }
  }
}
