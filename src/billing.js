// Billing adapter. Native builds swap this for StoreKit 2 / Google Play Billing:
//  - displayPrice() returns the store's localized price string for the SKU,
//  - purchase() returns the platform receipt, which the server validates before Coins are granted.
// The web test build has no real store: it shows reference USD prices and runs test purchases that the
// studio server validates as TEST receipts (no money involved). Without the server, purchases are unavailable.
export function createBilling({ econ }) {
  const packs = Object.fromEntries(econ.store.packs.map((p) => [p.sku, p]));
  return {
    displayPrice(sku) {
      const p = packs[sku];
      return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(p.usdCents / 100);
    },
    async purchase(sku) {
      const p = packs[sku];
      if (!p || !p.enabled || p.usdCents < econ.store.minimumUsdCents) return { ok: false, reason: "invalid" };
      const receipt = `TEST-${sku}-${Date.now()}`;
      try {
        const r = await fetch("api/purchases/validate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sku, receipt, platform: "web-test" }) });
        if (r.status === 404) return { ok: false, reason: "unavailable" };
        const v = await r.json();
        return v.valid ? { ok: true, receipt, validated: true, coins: v.coins } : { ok: false, reason: "invalid" };
      } catch { return { ok: false, reason: "network" }; }
    },
  };
}
