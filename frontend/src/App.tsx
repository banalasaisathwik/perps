import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { ArrowRightLeft, CheckCircle2, ChevronDown, CircleHelp, ClipboardList, History, Layers, Layers3, LogOut, RefreshCw, ShieldCheck, X } from "lucide-react";

type Side = "long" | "short";
type OrderType = "limit" | "market";
type OrderStatus = "open" | "partially_filled" | "filled" | "cancelled";
type View = "trading" | "open" | "positions" | "history";
type Session = { token: string; userId: string; username: string };
type Level = { price: number; qty: number };
type Depth = { symbol: string; bids: Level[]; asks: Level[] };
type Position = { orderId: string; symbol: string; side: Side; qty: number; averagePrice: number; leverage: number; margin: number; liquidationPrice: number; pnL: number | null };
type Account = { balance: { available: number; locked: number }; positions: Position[] };
type Fill = { fillId: string; qty: number; price: number };
type Order = { orderId: string; symbol: string; side: Side; type: OrderType; price: number | null; qty: number; leverage: number; filledQty: number; status: OrderStatus; fills: Fill[]; createdAt: number };
type Notice = { kind: "success" | "error" | "info"; text: string };

const SYMBOL = "BTCUSDC";
const SESSION_KEY = "perps.v1.session";
const API_BASE = (import.meta.env.VITE_API_URL || "/api").replace(/\/$/, "");

function currentSession(): Session | null {
  try {
    const value = sessionStorage.getItem(SESSION_KEY);
    if (!value) return null;
    const session: unknown = JSON.parse(value);
    if (session && typeof session === "object" && "token" in session && "userId" in session && "username" in session && typeof session.token === "string" && typeof session.userId === "string" && typeof session.username === "string") return session as Session;
  } catch {
    // Invalid or unavailable storage is treated as a signed-out session.
  }
  return null;
}

async function api<T>(path: string, init: RequestInit = {}, token?: string): Promise<T> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, { ...init, headers: { ...headers, ...(init.headers as Record<string, string> | undefined) } });
  } catch { throw new Error("Cannot reach the V1 API. Start the backend on port 3000."); }
  const body = await response.text();
  let data: unknown;
  try { data = body ? JSON.parse(body) : null; } catch { data = body; }
  if (!response.ok) {
    const error = data && typeof data === "object" && "error" in data ? String(data.error) : `Request failed (${response.status})`;
    throw new Error(error);
  }
  return data as T;
}

const usd = (value: number, decimals = 2) => new Intl.NumberFormat("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(value);
const number = (value: number) => new Intl.NumberFormat("en-US", { maximumFractionDigits: 8 }).format(value);
const dateTime = (value: number) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(value));

function BookRows({ levels, side, onChoosePrice }: { levels: Level[]; side: "bid" | "ask"; onChoosePrice: (price: number) => void }) {
  const cumulative = useMemo(() => {
    if (side === "ask") {
      let running = 0;
      return [...levels].reverse().map((level) => { running += level.qty; return running; }).reverse();
    }
    let running = 0;
    return levels.map((level) => { running += level.qty; return running; });
  }, [levels, side]);
  if (!levels.length) return <div className="book-empty">No {side === "ask" ? "sell" : "buy"} orders</div>;
  const maxTotal = Math.max(...cumulative, 1);
  return <div className={`book-entries ${side === "ask" ? "asks" : "bids"}`}>
    {levels.map((level, index) => <button className="book-entry" type="button" key={`${level.price}-${index}`} onClick={() => onChoosePrice(level.price)} title={`Use ${usd(level.price)} USDC as the limit price`} aria-label={`${side === "ask" ? "Sell" : "Buy"} order: ${number(level.qty)} BTC at ${usd(level.price)} USDC. Use this price.`}>
      <span className={`side-title ${side}`}>{side === "ask" ? "Ask" : "Bid"}</span>
      <span className={`price ${side}`}>{usd(level.price)}</span>
      <span>{number(level.qty)}</span>
      <span className="total"><span className="total-value">{number(cumulative[index])}</span><span className="bar-track"><span className={`bar ${side}`} style={{ width: `${Math.max(7, Math.min(100, (cumulative[index] / maxTotal) * 100))}%` }} /></span></span>
    </button>)}
  </div>;
}

function OrderTable({ orders, showCancel, cancelling, onCancel }: { orders: Order[]; showCancel: boolean; cancelling: string | null; onCancel: (orderId: string) => void }) {
  return <div className="table-scroll" tabIndex={0} role="region" aria-label={showCancel ? "Outstanding orders table" : "Order history table"}>
    <table className="activity-table">
      <thead><tr><th scope="col">Order ID</th><th scope="col">Side</th><th scope="col">Type</th><th scope="col">Price (USDC)</th><th scope="col">Quantity (BTC)</th><th scope="col">Filled (BTC)</th><th scope="col">Leverage</th><th scope="col">Status</th><th scope="col">Created</th><th scope="col">{showCancel ? "Action" : "Fills"}</th></tr></thead>
      <tbody>{orders.map(order => <tr key={order.orderId}>
        <td title={order.orderId}>#{order.orderId.slice(0, 8)}</td>
        <td><span className={`side-badge ${order.side === "long" ? "buy" : "sell"}`}>{order.side === "long" ? "Buy" : "Sell"}</span></td>
        <td>{order.type === "limit" ? "Limit" : "Market"}</td>
        <td>{order.price === null ? "Market" : usd(order.price)}</td>
        <td>{number(order.qty)}</td><td>{number(order.filledQty)}</td><td>{order.leverage}×</td>
        <td><span className={`order-status ${order.status}`}>{order.status.replace("_", " ")}</span></td><td>{dateTime(order.createdAt)}</td>
        <td>{showCancel ? order.type === "limit" && (order.status === "open" || order.status === "partially_filled") && <button className="cancel-button" type="button" disabled={cancelling === order.orderId} onClick={() => onCancel(order.orderId)} aria-label={`Cancel order ${order.orderId}`}>{cancelling === order.orderId ? "Cancelling..." : "Cancel"}</button>
          : order.fills.length ? <details className="fill-details"><summary>{order.fills.length} {order.fills.length === 1 ? "fill" : "fills"}</summary><ul>{order.fills.map(fill => <li key={fill.fillId}>{number(fill.qty)} BTC @ {usd(fill.price)} USDC</li>)}</ul></details> : "—"}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}

export default function App() {
  const [session, setSession] = useState<Session | null>(currentSession);
  const [authMode, setAuthMode] = useState<"signin" | "signup">("signin");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [authPending, setAuthPending] = useState(false);
  const [depth, setDepth] = useState<Depth | null>(null);
  const [depthError, setDepthError] = useState(false);
  const [depthLimit, setDepthLimit] = useState(10);
  const [account, setAccount] = useState<Account | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [ordersLoaded, setOrdersLoaded] = useState(false);
  const [lastOrder, setLastOrder] = useState<Order | null>(null);
  const [side, setSide] = useState<Side>("long");
  const [orderType, setOrderType] = useState<OrderType>("limit");
  const [price, setPrice] = useState("90000");
  const [qty, setQty] = useState("0.01");
  const [leverage, setLeverage] = useState("5");
  const [orderPending, setOrderPending] = useState(false);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [activeView, setActiveView] = useState<View>("trading");
  const [profileOpen, setProfileOpen] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  const loadDepth = useCallback(async () => {
    try { setDepth(await api<Depth>(`/depth/${SYMBOL}`)); setDepthError(false); }
    catch { setDepthError(true); }
  }, []);

  const loadAccount = useCallback(async () => {
    if (!session) return;
    try { setAccount(await api<Account>("/balances", {}, session.token)); }
    catch { /* Keep the last known value; the next poll may recover. */ }
  }, [session]);

  const loadOrders = useCallback(async () => {
    if (!session) return;
    try { setOrders(await api<Order[]>("/orders", {}, session.token)); setOrdersLoaded(true); }
    catch { /* Keep the last known history until the next database-backed poll. */ }
  }, [session]);

  useEffect(() => { void loadDepth(); const timer = window.setInterval(() => void loadDepth(), 3000); return () => window.clearInterval(timer); }, [loadDepth]);
  useEffect(() => {
    setOrdersLoaded(false);
    if (!session) { setAccount(null); setOrders([]); setLastOrder(null); return; }
    void loadAccount(); void loadOrders();
    const timer = window.setInterval(() => { void loadAccount(); void loadOrders(); }, 5000);
    return () => window.clearInterval(timer);
  }, [session, loadAccount, loadOrders]);
  useEffect(() => { if (!notice) return; const timer = window.setTimeout(() => setNotice(null), 4500); return () => window.clearTimeout(timer); }, [notice]);

  async function handleAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!username.trim() || !password) { setNotice({ kind: "error", text: "Enter a username and password." }); return; }
    setAuthPending(true); setNotice(null);
    try {
      const result = await api<Session>(authMode === "signin" ? "/signin" : "/signup", { method: "POST", body: JSON.stringify({ username: username.trim(), password }) });
      const next = { token: result.token, userId: result.userId, username: result.username };
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(next)); setSession(next); setPassword("");
      setNotice({ kind: "success", text: `Signed in as ${next.username}. You can now place manual orders.` });
    } catch (error) { setNotice({ kind: "error", text: (error as Error).message }); }
    finally { setAuthPending(false); }
  }

  function logout() {
    sessionStorage.removeItem(SESSION_KEY); setSession(null); setProfileOpen(false);
    setNotice({ kind: "info", text: "Signed out. Sign in as another user to match the resting order." });
  }

  async function handleOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!session) return;
    const quantity = Number(qty), multiplier = Number(leverage), limitPrice = Number(price);
    if (!(quantity > 0) || !(multiplier > 0) || (orderType === "limit" && !(limitPrice > 0))) { setNotice({ kind: "error", text: "Enter a positive quantity, leverage, and limit price." }); return; }
    setOrderPending(true); setNotice(null);
    try {
      const placed = await api<Order>("/create-order", { method: "POST", body: JSON.stringify({ symbol: SYMBOL, side, type: orderType, price: orderType === "limit" ? limitPrice : null, qty: quantity, leverage: multiplier }) }, session.token);
      setLastOrder(placed);
      setNotice({ kind: "success", text: placed.status === "filled" ? "Order matched and filled." : placed.status === "cancelled" ? "Order returned as cancelled. Market orders require opposite-side liquidity." : `Order accepted with status ${placed.status.replace("_", " ")}.` });
      await Promise.all([loadDepth(), loadOrders(), loadAccount()]);
    } catch (error) { setNotice({ kind: "error", text: (error as Error).message }); }
    finally { setOrderPending(false); }
  }

  async function cancelOrder(orderId: string) {
    if (!session) return;
    setCancelling(orderId);
    try { await api<Order>(`/order/${encodeURIComponent(orderId)}`, { method: "DELETE" }, session.token); setNotice({ kind: "success", text: "Order cancelled." }); await Promise.all([loadDepth(), loadOrders(), loadAccount()]); }
    catch (error) { setNotice({ kind: "error", text: (error as Error).message }); }
    finally { setCancelling(null); }
  }

  function chooseBookPrice(nextPrice: number) { setOrderType("limit"); setPrice(String(nextPrice)); setNotice({ kind: "info", text: `Limit price set to ${usd(nextPrice)} USDC.` }); }

  const asks = depth?.asks.slice(0, depthLimit).reverse() ?? [];
  const bids = depth?.bids.slice(0, depthLimit) ?? [];
  const bestAsk = depth?.asks[0]?.price, bestBid = depth?.bids[0]?.price;
  const spread = bestAsk !== undefined && bestBid !== undefined ? bestAsk - bestBid : null;
  const spreadPercent = spread !== null && bestAsk !== undefined && bestAsk > 0 ? (spread / bestAsk) * 100 : null;
  const qtyNumber = Number(qty), priceNumber = Number(price), leverageNumber = Number(leverage);
  const effectivePrice = orderType === "limit" ? priceNumber : side === "long" ? bestAsk : bestBid;
  const notional = effectivePrice !== undefined && effectivePrice > 0 && qtyNumber > 0 ? effectivePrice * qtyNumber : null;
  const estimatedMargin = notional !== null && leverageNumber > 0 ? notional / leverageNumber : null;
  const openOrders = orders.filter((order) => order.status === "open" || order.status === "partially_filled");
  const viewTitle = { trading: "Trading", open: "Open Orders", positions: "Positions", history: "History" }[activeView];
  const activityOrders = activeView === "open" ? openOrders : orders;
  const navigation = [
    { id: "trading", label: "Trading", icon: ArrowRightLeft },
    { id: "open", label: "Open Orders", icon: ClipboardList, count: session && ordersLoaded ? openOrders.length : undefined },
    { id: "positions", label: "Positions", icon: Layers, count: account?.positions.length },
    { id: "history", label: "History", icon: History },
  ] as const;

  function navigate(view: View) {
    setActiveView(view); setProfileOpen(false);
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }

  return <div className="app-shell">
    <header className="site-header"><div className="header-content">
      <div className="header-left"><div className="brand">perps<span>.</span></div><span className="current-view">{viewTitle}</span></div>
      <div className="header-right"><div className="paper-pill" title="Paper trading environment"><Layers3 size={17} /><span>Paper trading</span></div><div className="profile"><div className="avatar">{session ? session.username.charAt(0).toUpperCase() : "G"}</div><button className="profile-toggle" type="button" aria-label="View account menu" aria-expanded={profileOpen} onClick={() => setProfileOpen((open) => !open)}><ChevronDown size={19} /></button>{profileOpen && <div className="profile-menu"><strong>{session?.username ?? "Guest"}</strong><span>{session ? "Paper trading account" : "Sign in to trade"}</span><span>Available: {account ? `${usd(account.balance.available)} USDC` : "—"}</span>{session && <button type="button" onClick={logout}><LogOut size={14} /> Sign out</button>}</div>}</div></div>
    </div></header>

    <main className="dashboard">
      <div id="view-trading" className="trading-view" hidden={activeView !== "trading"}>
      <section className="market-strip panel" aria-label="BTC USDC market overview">
        <div className="asset-picker"><span className="bitcoin-badge">₿</span><span className="asset-heading"><strong>BTC / USDC</strong><small>Perpetuals · Manual matching engine</small></span></div>
        <div className="market-stat connected"><span className="stat-label"><span className={`connection-dot ${depthError ? "offline" : ""}`} />{depthError ? "Disconnected" : "Connected"}</span><small>{depthError ? "Backend unavailable" : "Real engine data"}</small></div>
        <div className="market-stat"><span className="stat-label">Best bid</span><span className="stat-value green">{bestBid === undefined ? "—" : `${usd(bestBid)} USDC`}</span></div>
        <div className="market-stat"><span className="stat-label">Best ask</span><span className="stat-value red">{bestAsk === undefined ? "—" : `${usd(bestAsk)} USDC`}</span></div>
        <div className="market-stat"><span className="stat-label">Spread</span><span className="stat-value">{spread === null ? "—" : `${usd(spread)} USDC`}</span><small>{spreadPercent === null ? "" : `(${spreadPercent.toFixed(4)}%)`}</small></div>
        <div className="market-stat last"><span className="stat-label">Available balance</span><span className="stat-value">{account ? `${usd(account.balance.available)} USDC` : "—"}</span><small>{account ? `${usd(account.balance.locked)} USDC locked` : session ? "Loading account" : "Sign in to view"}</small></div>
      </section>

      <div className="trading-layout">
        <section className="order-book panel" aria-label="Order book">
          <div className="panel-top"><div><h2 className="panel-title">Order Book</h2><p>Live backend liquidity · refreshed every 3s</p></div><div className="depth-actions"><button type="button" className="refresh-button" onClick={() => void loadDepth()} aria-label="Refresh order book"><RefreshCw size={15} /></button><select className="depth-select" aria-label="Order book depth" value={depthLimit} onChange={(event) => setDepthLimit(Number(event.target.value))}><option value="6">Depth: 6</option><option value="10">Depth: 10</option><option value="15">Depth: 15</option></select></div></div>
          <div className="depth-labels"><span className="side-title ask">Sell Asks</span><span>Price (USDC)</span><span>Amount (BTC)</span><span>Total (BTC)</span></div>
          <BookRows levels={asks} side="ask" onChoosePrice={chooseBookPrice} />
          <div className="book-spread">Spread: {spread === null ? "—" : `${usd(spread)} USDC${spreadPercent === null ? "" : ` (${spreadPercent.toFixed(4)}%)`}`}</div>
          <div className="depth-labels book-bottom-labels"><span className="side-title bid">Buy Bids</span><span>Price (USDC)</span><span>Amount (BTC)</span><span>Total (BTC)</span></div>
          <BookRows levels={bids} side="bid" onChoosePrice={chooseBookPrice} />
          <p className="real-data-note"><ShieldCheck size={13} /> Real orders only — no simulated depth</p>
        </section>

        <section className="trade-panel panel" aria-label={session ? "Place order" : "Trading account"}>
          <h2 className="panel-title">{session ? "Place Order" : "Trading Account"}</h2>
          {session ? <form onSubmit={handleOrder}>
            <div className="side-switch" role="group" aria-label="Order side"><button type="button" className={side === "long" ? "selected buy" : "buy"} aria-pressed={side === "long"} onClick={() => setSide("long")}>Buy / Long</button><button type="button" className={side === "short" ? "selected sell" : "sell"} aria-pressed={side === "short"} onClick={() => setSide("short")}>Sell / Short</button></div>
            <div className="order-kind" role="group" aria-label="Order type"><button type="button" className={orderType === "limit" ? "selected" : ""} aria-pressed={orderType === "limit"} onClick={() => setOrderType("limit")}>Limit</button><button type="button" className={orderType === "market" ? "selected" : ""} aria-pressed={orderType === "market"} onClick={() => setOrderType("market")}>Market</button></div>
            <div className="form-field"><label htmlFor="priceInput">Price</label>{orderType === "limit" ? <div className="control"><input id="priceInput" type="number" min="0.00001" step="any" required value={price} onChange={(event) => setPrice(event.target.value)} /><span className="unit">USDC</span></div> : <div className="market-placeholder">At market price</div>}</div>
            <div className="form-field"><label htmlFor="amountInput">Amount</label><div className="control"><input id="amountInput" type="number" min="0.000001" step="any" required value={qty} onChange={(event) => setQty(event.target.value)} /><span className="unit">BTC</span></div></div>
            <div className="form-field"><span>Leverage</span><div className="leverages" role="group" aria-label="Leverage">{[1, 2, 5, 10, 20].map((value) => <button type="button" key={value} className={leverage === String(value) ? "active" : ""} aria-pressed={leverage === String(value)} onClick={() => setLeverage(String(value))}>{value}×</button>)}</div></div>
            <div className="trade-summary" aria-live="polite"><div className="summary-line"><span>Estimated margin <span className="info-symbol" title="Notional amount divided by leverage">i</span></span><strong>{estimatedMargin === null ? "—" : `${usd(estimatedMargin)} USDC`}</strong></div><div className="summary-line"><span>Notional <span className="info-symbol" title="Order quantity multiplied by order price">i</span></span><strong>{notional === null ? "—" : `${usd(notional)} USDC`}</strong></div></div>
            <button className={`submit-order ${side === "short" ? "sell" : ""}`} disabled={orderPending || depthError} type="submit">{orderPending ? "Submitting..." : side === "long" ? "Place Buy Order" : "Place Sell Order"}</button>
            {lastOrder && <div className="last-result"><span>Last result</span><strong>{lastOrder.status.replace("_", " ")} · {number(lastOrder.filledQty)} / {number(lastOrder.qty)} BTC</strong></div>}
          </form> : <form className="auth-form" onSubmit={handleAuth}>
            <div className="auth-switch" role="group" aria-label="Account action"><button type="button" className={authMode === "signin" ? "active" : ""} onClick={() => setAuthMode("signin")}>Sign in</button><button type="button" className={authMode === "signup" ? "active" : ""} onClick={() => setAuthMode("signup")}>Create account</button></div>
            <label className="auth-label" htmlFor="username">Username</label><div className="control auth-control"><input id="username" autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} placeholder="e.g. trader_alice" required /></div>
            <label className="auth-label" htmlFor="password">Password</label><div className="control auth-control"><input id="password" autoComplete={authMode === "signup" ? "new-password" : "current-password"} type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Enter password" required /></div>
            <button className="submit-order" disabled={authPending || depthError} type="submit">{authPending ? "Connecting..." : authMode === "signin" ? "Sign In" : "Create Paper Account"}</button><p className="auth-note"><ShieldCheck size={14} /> Accounts are stored by the existing V1 API. Use test credentials only.</p>
          </form>}
        </section>
      </div>

      </div>

      {activeView !== "trading" && <section className="account-view panel" id={`view-${activeView}`} aria-labelledby="account-view-title">
        <div className="account-view-heading">
          <div><h1 id="account-view-title">{viewTitle}</h1><p>{activeView === "open" ? "Outstanding and partially filled orders" : activeView === "positions" ? "Your current paper-trading positions" : "Persisted orders and their execution fills"}</p></div>
          <div className="account-view-actions"><div className="balance-pills"><span>Available <strong>{account ? `${usd(account.balance.available)} USDC` : "—"}</strong></span><span>Locked <strong>{account ? `${usd(account.balance.locked)} USDC` : "—"}</strong></span></div><button className="refresh-button" type="button" onClick={() => void Promise.all([loadOrders(), loadAccount()])} disabled={!session} aria-label={`Refresh ${viewTitle.toLowerCase()}`}><RefreshCw size={16} /></button></div>
        </div>
        {!session ? <div className="empty-state"><p>Sign in to view your {viewTitle.toLowerCase()}.</p><button className="sign-in-link" type="button" onClick={() => navigate("trading")}>Go to sign in</button></div>
          : activeView === "positions" ? account?.positions.length ? <div className="table-scroll" tabIndex={0} role="region" aria-label="Positions table"><table className="activity-table positions-table">
            <thead><tr><th scope="col">Market</th><th scope="col">Side</th><th scope="col">Quantity (BTC)</th><th scope="col">Entry price (USDC)</th><th scope="col">Leverage</th><th scope="col">Margin (USDC)</th></tr></thead>
            <tbody>{account.positions.map(position => <tr key={`${position.symbol}-${position.side}`}><td>{position.symbol}</td><td><span className={`side-badge ${position.side === "long" ? "buy" : "sell"}`}>{position.side === "long" ? "Long" : "Short"}</span></td><td>{number(position.qty)}</td><td>{usd(position.averagePrice)}</td><td>{position.leverage}×</td><td>{usd(position.margin)}</td></tr>)}</tbody>
          </table></div> : <div className="empty-state">{account ? "No open positions." : "Loading positions..."}</div>
          : activityOrders.length ? <OrderTable orders={activityOrders} showCancel={activeView === "open"} cancelling={cancelling} onCancel={orderId => void cancelOrder(orderId)} />
          : <div className="empty-state">{!ordersLoaded ? "Loading orders..." : activeView === "open" ? "No open orders." : "No order history."}</div>}
      </section>}
      <p className="data-notice">Paper trading only · Order book, account balances, positions, and order results come from the existing backend and matching engine.</p>
    </main>

    <nav className="navigation-dock" aria-label="Main navigation">
      {navigation.map(({ id, label, icon: Icon, ...item }) => <button key={id} className={`dock-item ${activeView === id ? "active" : ""}`} type="button" aria-current={activeView === id ? "page" : undefined} onClick={() => navigate(id)}>
        <Icon size={19} aria-hidden="true" /><span>{label}</span>{"count" in item && item.count !== undefined && <span className="dock-count" aria-label={`${item.count} ${label.toLowerCase()}`}>{item.count}</span>}
      </button>)}
    </nav>

    {notice && <div className={`toast ${notice.kind}`} role="status" aria-live="polite">{notice.kind === "success" ? <CheckCircle2 size={17} /> : <CircleHelp size={17} />}<span>{notice.text}</span><button type="button" onClick={() => setNotice(null)} aria-label="Dismiss notification"><X size={15} /></button></div>}
  </div>;
}
