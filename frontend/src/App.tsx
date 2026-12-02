import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  Activity,
  ArrowDownLeft,
  ArrowRightLeft,
  ArrowUpRight,
  CheckCircle2,
  CircleHelp,
  Clock3,
  Layers3,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Wallet,
  X,
} from "lucide-react";

type Side = "long" | "short";
type OrderType = "limit" | "market";
type OrderStatus = "open" | "partially_filled" | "filled" | "cancelled";
type Session = { token: string; userId: string; username: string };
type Level = { price: number; qty: number };
type Depth = { symbol: string; bids: Level[]; asks: Level[] };
type Position = {
  orderId: string;
  symbol: string;
  side: Side;
  qty: number;
  averagePrice: number;
  leverage: number;
  margin: number;
  liquidationPrice: number;
  pnL: number | null;
};
type Account = {
  balance: { available: number; locked: number };
  positions: Position[];
};
type Fill = { fillId: string; qty: number; price: number };
type Order = {
  orderId: string;
  symbol: string;
  side: Side;
  type: OrderType;
  price: number | null;
  qty: number;
  leverage: number;
  filledQty: number;
  status: OrderStatus;
  fills: Fill[];
  createdAt: number;
};
type Notice = { kind: "success" | "error" | "info"; text: string };

const SYMBOL = "BTCUSDC";
const SESSION_KEY = "perps.v1.session";
const API_BASE = (import.meta.env.VITE_API_URL || "/api").replace(/\/$/, "");

function currentSession(): Session | null {
  try {
    const value = sessionStorage.getItem(SESSION_KEY);
    if (!value) return null;
    const session: unknown = JSON.parse(value);
    if (
      session &&
      typeof session === "object" &&
      "token" in session &&
      "userId" in session &&
      "username" in session &&
      typeof session.token === "string" &&
      typeof session.userId === "string" &&
      typeof session.username === "string"
    ) {
      return session as Session;
    }
  } catch {
    // Invalid or unavailable storage is treated as a signed-out session.
  }
  return null;
}

function orderStorageKey(userId: string): string {
  return `perps.v1.orders.${userId}`;
}

function storedOrderIds(userId: string): string[] {
  try {
    const raw = localStorage.getItem(orderStorageKey(userId));
    const value: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(value)
      ? value.filter((id): id is string => typeof id === "string").slice(0, 15)
      : [];
  } catch {
    return [];
  }
}

function rememberOrder(userId: string, orderId: string) {
  try {
    const ids = [orderId, ...storedOrderIds(userId).filter((id) => id !== orderId)].slice(0, 15);
    localStorage.setItem(orderStorageKey(userId), JSON.stringify(ids));
  } catch {
    // Browser storage may be unavailable; the order result remains visible.
  }
}

async function api<T>(path: string, init: RequestInit = {}, token?: string): Promise<T> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...init,
      headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
    });
  } catch {
    throw new Error("Cannot reach the V1 API. Start the backend on port 3000.");
  }

  const body = await response.text();
  let data: unknown;
  try {
    data = body ? JSON.parse(body) : null;
  } catch {
    data = body;
  }
  if (!response.ok) {
    const error = data && typeof data === "object" && "error" in data
      ? String(data.error)
      : `Request failed (${response.status})`;
    throw new Error(error);
  }
  return data as T;
}

const usd = (value: number, decimals = 2) =>
  new Intl.NumberFormat("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(value);
const number = (value: number) => new Intl.NumberFormat("en-US", { maximumFractionDigits: 5 }).format(value);

function BookRows({
  levels,
  side,
  maxQty,
  onSelectPrice,
}: {
  levels: Level[];
  side: "bid" | "ask";
  maxQty: number;
  onSelectPrice: (price: number) => void;
}) {
  if (!levels.length) {
    return <div className="book-empty">No {side === "ask" ? "sell" : "buy"} liquidity yet</div>;
  }
  return (
    <div className="book-rows">
      {levels.map((level, index) => (
        <button type="button" className={`book-row ${side}`} key={`${level.price}-${index}`} onClick={() => onSelectPrice(level.price)} aria-label={`Select price ${level.price}`} title="Use this price for a limit order">
          <span className="depth-bar" style={{ width: `${Math.min(100, (level.qty / maxQty) * 100)}%` }} />
          <span className="book-price">{usd(level.price)}</span>
          <span className="book-qty">{number(level.qty)}</span>
          <span className="book-total">{usd(level.price * level.qty)}</span>
        </button>
      ))}
    </div>
  );
}

export default function App() {
  const [session, setSession] = useState<Session | null>(currentSession);
  const [authMode, setAuthMode] = useState<"signin" | "signup">("signin");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [authPending, setAuthPending] = useState(false);
  const [depth, setDepth] = useState<Depth | null>(null);
  const [depthError, setDepthError] = useState(false);
  const [account, setAccount] = useState<Account | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [lastOrder, setLastOrder] = useState<Order | null>(null);
  const [side, setSide] = useState<Side>("long");
  const [orderType, setOrderType] = useState<OrderType>("limit");
  const [price, setPrice] = useState("90000");
  const [qty, setQty] = useState("0.01");
  const [leverage, setLeverage] = useState("5");
  const [orderPending, setOrderPending] = useState(false);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [activityTab, setActivityTab] = useState<"open" | "history" | "positions">("open");

  const loadDepth = useCallback(async () => {
    try {
      const result = await api<Depth>(`/depth/${SYMBOL}`);
      setDepth(result);
      setDepthError(false);
    } catch {
      setDepthError(true);
    }
  }, []);

  const loadAccount = useCallback(async () => {
    if (!session) return;
    try {
      setAccount(await api<Account>("/balances", {}, session.token));
    } catch {
      // Keep last known value; next poll may recover.
    }
  }, [session]);

  const loadOrders = useCallback(async () => {
    if (!session) return;
    const ids = storedOrderIds(session.userId);
    if (!ids.length) {
      setOrders([]);
      return;
    }
    const found = await Promise.allSettled(
      ids.map((id) => api<Order>(`/order/${encodeURIComponent(id)}`, {}, session.token)),
    );
    setOrders(
      found
        .filter((entry): entry is PromiseFulfilledResult<Order> => entry.status === "fulfilled")
        .map((entry) => entry.value)
        .sort((a, b) => b.createdAt - a.createdAt),
    );
  }, [session]);

  useEffect(() => {
    void loadDepth();
    const timer = window.setInterval(() => void loadDepth(), 3000);
    return () => window.clearInterval(timer);
  }, [loadDepth]);

  useEffect(() => {
    if (!session) {
      setAccount(null);
      setOrders([]);
      setLastOrder(null);
      return;
    }
    void loadAccount();
    void loadOrders();
    const timer = window.setInterval(() => {
      void loadAccount();
      void loadOrders();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [session, loadAccount, loadOrders]);

  async function handleAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!username.trim() || !password) {
      setNotice({ kind: "error", text: "Enter a username and password." });
      return;
    }
    setAuthPending(true);
    setNotice(null);
    try {
      const result = await api<Session>(authMode === "signin" ? "/signin" : "/signup", {
        method: "POST",
        body: JSON.stringify({ username: username.trim(), password }),
      });
      const next = { token: result.token, userId: result.userId, username: result.username };
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(next));
      setSession(next);
      setPassword("");
      setNotice({ kind: "success", text: `Signed in as ${next.username}. You can now place manual orders.` });
    } catch (error) {
      setNotice({ kind: "error", text: (error as Error).message });
    } finally {
      setAuthPending(false);
    }
  }

  function logout() {
    sessionStorage.removeItem(SESSION_KEY);
    setSession(null);
    setNotice({ kind: "info", text: "Signed out. Sign in as another user to match the resting order." });
  }

  async function handleOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!session) return;
    const quantity = Number(qty);
    const multiplier = Number(leverage);
    const limitPrice = Number(price);
    if (!(quantity > 0) || !(multiplier > 0) || (orderType === "limit" && !(limitPrice > 0))) {
      setNotice({ kind: "error", text: "Enter a positive quantity, leverage, and limit price." });
      return;
    }
    setOrderPending(true);
    setNotice(null);
    try {
      const placed = await api<Order>("/create-order", {
        method: "POST",
        body: JSON.stringify({
          symbol: SYMBOL,
          side,
          type: orderType,
          price: orderType === "limit" ? limitPrice : null,
          qty: quantity,
          leverage: multiplier,
        }),
      }, session.token);
      rememberOrder(session.userId, placed.orderId);
      setLastOrder(placed);
      setNotice({
        kind: "success",
        text: placed.status === "filled"
          ? "Order matched and filled."
          : placed.status === "cancelled"
            ? "Order returned as cancelled. Market orders require opposite-side liquidity."
            : `Order accepted with status ${placed.status.replace("_", " ")}.`,
      });
      await Promise.all([loadDepth(), loadOrders(), loadAccount()]);
    } catch (error) {
      setNotice({ kind: "error", text: (error as Error).message });
    } finally {
      setOrderPending(false);
    }
  }

  async function cancelOrder(orderId: string) {
    if (!session) return;
    setCancelling(orderId);
    try {
      await api<Order>(`/order/${encodeURIComponent(orderId)}`, { method: "DELETE" }, session.token);
      setNotice({ kind: "success", text: "Cancellation request completed." });
      await Promise.all([loadDepth(), loadOrders(), loadAccount()]);
    } catch (error) {
      setNotice({ kind: "error", text: (error as Error).message });
    } finally {
      setCancelling(null);
    }
  }

  const asks = depth?.asks.slice(0, 7).reverse() ?? [];
  const bids = depth?.bids.slice(0, 7) ?? [];
  const maxQty = Math.max(1, ...asks.map((level) => level.qty), ...bids.map((level) => level.qty));
  const bestAsk = depth?.asks[0]?.price;
  const bestBid = depth?.bids[0]?.price;
  const spread = bestAsk !== undefined && bestBid !== undefined ? bestAsk - bestBid : null;
  const qtyNumber = Number(qty);
  const priceNumber = Number(price);
  const leverageNumber = Number(leverage);
  const estimatedMargin = orderType === "limit" && priceNumber > 0 && qtyNumber > 0 && leverageNumber > 0
    ? (priceNumber * qtyNumber) / leverageNumber : null;

  const openOrders = orders.filter((order) => order.status === "open" || order.status === "partially_filled");
  const orderHistory = orders.filter((order) => order.status === "filled" || order.status === "cancelled");
  const displayOrders = activityTab === "open" ? openOrders : orderHistory;
  const selectBookPrice = (value: number) => {
    setPrice(String(value));
    setOrderType("limit");
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <div className="brand-symbol"><Layers3 size={19} strokeWidth={2.7} /></div>
            <span className="brand-name">perps<span>.</span></span>
            <span className="topbar-separator" />
            <span className="topbar-section">Trading terminal</span>
          </div>
          <div className="topbar-actions">
            <span className="environment-label"><span className="status-dot" /> Paper environment</span>
            {session ? (
              <div className="user-chip">
                <span className="user-avatar">{session.username.charAt(0).toUpperCase()}</span>
                <span className="user-name">{session.username}</span>
                <button type="button" onClick={logout} className="logout-button" title="Sign out / switch account" aria-label="Sign out"><LogOut size={16} /></button>
              </div>
            ) : <span className="guest-label">Not signed in</span>}
          </div>
        </div>
      </header>

      <main className="terminal">
        <div className="market-top">
          <div className="market-identity">
            <div className="btc-icon">₿</div>
            <div>
              <div className="market-eyebrow">PERPETUALS / MANUAL MATCHING</div>
              <h1>BTC <span>/ USDC</span></h1>
              <p>One market. Real orders. No automated trading bots.</p>
            </div>
          </div>
          <div className="market-actions">
            <div className={"health-indicator " + (depthError ? "unavailable" : depth ? "connected" : "connecting")}>
              <span className="health-dot" />
              {depthError ? "Engine unavailable" : depth ? "Order book connected" : "Connecting to engine"}
            </div>
            <button type="button" className="refresh-button" onClick={() => { void loadDepth(); void loadAccount(); void loadOrders(); }} aria-label="Refresh market and account" title="Refresh"><RefreshCw size={17} /></button>
          </div>
        </div>

        {notice && (
          <div className={"notice " + notice.kind} role="status">
            {notice.kind === "success" ? <CheckCircle2 size={17} /> : <CircleHelp size={17} />}
            <span>{notice.text}</span>
            <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss"><X size={16} /></button>
          </div>
        )}

        <div className="market-stats">
          <div className="market-stat">
            <span>Best bid <small>highest buyer</small></span>
            <strong className="green-text">{bestBid === undefined ? "—" : usd(bestBid)} <em>USDC</em></strong>
          </div>
          <div className="market-stat">
            <span>Best ask <small>lowest seller</small></span>
            <strong className="red-text">{bestAsk === undefined ? "—" : usd(bestAsk)} <em>USDC</em></strong>
          </div>
          <div className="market-stat">
            <span>Spread</span>
            <strong>{spread === null ? "—" : usd(spread)} {spread === null ? "" : <em>USDC</em>}</strong>
          </div>
          <div className="market-stat">
            <span><Wallet size={13} /> Available balance</span>
            <strong>{account ? "$" + usd(account.balance.available) : "—"} <em>{account ? "USD" : ""}</em></strong>
          </div>
        </div>

        <div className="trading-grid">
          <section className="surface book-panel">
            <div className="surface-header">
              <div><h2>Order book</h2><p>Orders submitted to your matching engine</p></div>
              <span className="header-tag"><Activity size={13} /> Refreshes every 3s</span>
            </div>
            <div className="book-column-labels">
              <span>Price (USDC)</span><span>Amount (BTC)</span><span>Total (USDC)</span>
            </div>
            <div className="book-section-title"><span className="sell-indicator" /> Asks · Sell orders</div>
            <BookRows levels={asks} side="ask" maxQty={maxQty} onSelectPrice={selectBookPrice} />
            <div className="spread-divider">
              <span>SPREAD</span>
              <strong>{spread === null ? "No two-sided market" : usd(spread) + " USDC"}</strong>
              <span>BTC / USDC</span>
            </div>
            <div className="book-section-title"><span className="buy-indicator" /> Bids · Buy orders</div>
            <BookRows levels={bids} side="bid" maxQty={maxQty} onSelectPrice={selectBookPrice} />
            <div className="book-footer">
              <ShieldCheck size={15} />
              <span>Only actual resting orders appear here. Select a price to prefill the order ticket.</span>
            </div>
          </section>

          <section className="surface ticket-panel">
            <div className="surface-header">
              <div><h2>{session ? "Place order" : "Start trading"}</h2><p>{session ? "Send a manual order directly to the engine" : "Sign in with a paper-trading account"}</p></div>
              <span className="header-tag blue"><ArrowRightLeft size={13} /> Paper only</span>
            </div>
            {session ? (
              <form className="order-form" onSubmit={handleOrder}>
                <div className="side-selector" role="group" aria-label="Buy or sell">
                  <button type="button" className={side === "long" ? "selected buy" : ""} onClick={() => setSide("long")}><ArrowDownLeft size={16} /> Buy / Long</button>
                  <button type="button" className={side === "short" ? "selected sell" : ""} onClick={() => setSide("short")}><ArrowUpRight size={16} /> Sell / Short</button>
                </div>
                <div className="form-row-label">Order type</div>
                <div className="type-selector" role="group" aria-label="Order type">
                  <button type="button" className={orderType === "limit" ? "active" : ""} onClick={() => setOrderType("limit")}>Limit</button>
                  <button type="button" className={orderType === "market" ? "active" : ""} onClick={() => setOrderType("market")}>Market</button>
                </div>
                {orderType === "limit" ? (
                  <label className="field-label">Limit price <span>USDC</span>
                    <div className="input-shell"><input type="number" inputMode="decimal" step="any" min="0.00001" required value={price} onChange={(event) => setPrice(event.target.value)} /><strong>USDC</strong></div>
                  </label>
                ) : <div className="market-order-hint">Executes against available orders on the opposite side of this book.</div>}
                <label className="field-label">Quantity <span>BTC</span>
                  <div className="input-shell"><input type="number" inputMode="decimal" step="any" min="0.000001" required value={qty} onChange={(event) => setQty(event.target.value)} /><strong>BTC</strong></div>
                </label>
                <label className="field-label">Leverage <span>Demo configuration</span>
                  <div className="input-shell"><select value={leverage} onChange={(event) => setLeverage(event.target.value)}>
                    <option value="1">1×</option><option value="2">2×</option><option value="5">5×</option><option value="10">10×</option><option value="20">20×</option>
                  </select><strong>LEV</strong></div>
                </label>
                <div className="order-summary">
                  <div><span>Notional value</span><strong>{orderType === "limit" && qtyNumber > 0 && priceNumber > 0 ? "$" + usd(qtyNumber * priceNumber) : "At execution"}</strong></div>
                  <div><span>Estimated margin</span><strong>{estimatedMargin === null ? "At execution" : "$" + usd(estimatedMargin)}</strong></div>
                  <div><span>Available (paper USD)</span><strong>{account ? "$" + usd(account.balance.available) : "—"}</strong></div>
                </div>
                <button type="submit" className={"trade-button " + (side === "long" ? "buy" : "sell")} disabled={orderPending || depthError}>
                  {orderPending ? "Submitting order..." : side === "long" ? "Place buy order" : "Place sell order"} <ArrowUpRight size={17} />
                </button>
                <div className="trade-caption"><ShieldCheck size={14} /> Paper trading. No actual funds or automated orders.</div>
                {lastOrder && (
                  <div className="order-result" role="status">
                    <CheckCircle2 size={16} />
                    <div><strong>Order {lastOrder.status.replace("_", " ")}</strong><span>{number(lastOrder.filledQty)} / {number(lastOrder.qty)} BTC filled</span></div>
                  </div>
                )}
              </form>
            ) : (
              <form className="auth-form" onSubmit={handleAuth}>
                <div className="type-selector auth-selector">
                  <button type="button" className={authMode === "signin" ? "active" : ""} onClick={() => setAuthMode("signin")}>Sign in</button>
                  <button type="button" className={authMode === "signup" ? "active" : ""} onClick={() => setAuthMode("signup")}>Create account</button>
                </div>
                <label className="field-label">Username
                  <div className="input-shell"><input value={username} autoComplete="username" onChange={(event) => setUsername(event.target.value)} placeholder="Enter username" required /></div>
                </label>
                <label className="field-label">Password
                  <div className="input-shell"><input value={password} type="password" autoComplete={authMode === "signup" ? "new-password" : "current-password"} onChange={(event) => setPassword(event.target.value)} placeholder="Enter password" required /></div>
                </label>
                <button className="trade-button buy" type="submit" disabled={authPending}>
                  {authPending ? "Connecting..." : authMode === "signin" ? "Sign in to trade" : "Create paper account"} <ArrowUpRight size={17} />
                </button>
                <div className="trade-caption"><ShieldCheck size={14} /> Use test credentials only. This is a demo exchange.</div>
              </form>
            )}
          </section>
        </div>

        <section className="surface activity-panel">
          <div className="activity-top">
            <div><h2>Your activity</h2><p>Positions and orders for your signed-in demo account</p></div>
            <button type="button" className="activity-refresh" onClick={() => { void loadOrders(); void loadAccount(); }} disabled={!session}><RefreshCw size={15} /> Refresh</button>
          </div>
          <div className="activity-tabs" role="tablist" aria-label="Account activity">
            <button type="button" role="tab" aria-selected={activityTab === "open"} className={activityTab === "open" ? "active" : ""} onClick={() => setActivityTab("open")}>Open orders <span>{openOrders.length}</span></button>
            <button type="button" role="tab" aria-selected={activityTab === "history"} className={activityTab === "history" ? "active" : ""} onClick={() => setActivityTab("history")}>Recent history <span>{orderHistory.length}</span></button>
            <button type="button" role="tab" aria-selected={activityTab === "positions"} className={activityTab === "positions" ? "active" : ""} onClick={() => setActivityTab("positions")}>Positions <span>{account?.positions.length ?? 0}</span></button>
          </div>
          {activityTab === "positions" ? (
            account?.positions.length ? (
              <div className="table-wrap"><table className="activity-table">
                <thead><tr><th>MARKET</th><th>SIDE</th><th>SIZE (BTC)</th><th>ENTRY PRICE</th><th>LEVERAGE</th><th>MARGIN</th></tr></thead>
                <tbody>{account.positions.map((position, index) => (
                  <tr key={position.orderId + "-" + index}>
                    <td className="cell-bold">{position.symbol}</td>
                    <td><span className={"side-tag " + position.side}>{position.side === "long" ? "Long" : "Short"}</span></td>
                    <td>{number(position.qty)}</td><td>{usd(position.averagePrice)}</td><td>{position.leverage}×</td><td>{"$" + usd(position.margin)}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            ) : <div className="activity-empty"><Wallet size={22} /><strong>No open positions</strong><p>Matched orders create paper positions.</p></div>
          ) : displayOrders.length ? (
            <div className="table-wrap"><table className="activity-table">
              <thead><tr><th>MARKET / SIDE</th><th>TYPE</th><th>LIMIT / EXEC. PRICE</th><th>FILLED</th><th>STATUS</th><th /></tr></thead>
              <tbody>{displayOrders.map((order) => (
                <tr key={order.orderId}>
                  <td><div className="cell-bold">{order.symbol}</div><span className={"side-tag " + order.side}>{order.side === "long" ? "Buy / Long" : "Sell / Short"}</span></td>
                  <td className="cell-capitalize">{order.type}</td>
                  <td>{order.price === null ? "Market" : usd(order.price)}</td>
                  <td>{number(order.filledQty)} / {number(order.qty)}</td>
                  <td><span className={"order-status " + order.status}>{order.status.replace("_", " ")}</span></td>
                  <td className="cell-actions">{order.type === "limit" && (order.status === "open" || order.status === "partially_filled") ? (
                    <button type="button" disabled={cancelling === order.orderId} onClick={() => void cancelOrder(order.orderId)} className="cancel-order">{cancelling === order.orderId ? "Cancelling..." : "Cancel"}</button>
                  ) : "—"}</td>
                </tr>
              ))}</tbody>
            </table></div>
          ) : <div className="activity-empty"><ArrowRightLeft size={22} /><strong>{session ? activityTab === "open" ? "No open orders" : "No completed orders yet" : "Sign in to see your orders"}</strong><p>{session ? "Orders placed from this browser appear here." : "Use a demo account to manage orders."}</p></div>}
          <div className="activity-footer"><Clock3 size={14} /> The UI remembers your 15 most recent order IDs from this browser. Trading state resets if the engine restarts.</div>
        </section>

        <details className="demo-guide">
          <summary><CircleHelp size={16} /> How do I test a trade without a bot?</summary>
          <div>Sign in as Alice and place a <strong>Sell / Short</strong> limit order at <strong>90,000 USDC</strong> for <strong>0.01 BTC</strong>. Sign out, create a Bob account, and place a <strong>Buy / Long</strong> limit order at the same price and quantity. The two orders will match if both are accepted by the engine.</div>
        </details>

        <footer className="terminal-footer">
          <span>PERPS LAB · Manual matching V1</span>
          <span>No price chart · No automatic orders · Paper trading only</span>
        </footer>
      </main>
    </div>
  );
}
