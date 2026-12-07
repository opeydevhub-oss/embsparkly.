import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import Stripe from "https://esm.sh/stripe@17.5.0?target=deno";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// Update this if your domain changes later, this is the only line that needs to change.
const SITE_URL = "https://embsparkly.com/";

function cleanAttribution(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, maxLength);
  return cleaned || null;
}

function calculateShipping(totalWeightKg: number) {
  if (totalWeightKg <= 0) return 0;
  if (totalWeightKg <= 0.8) return 5;
  if (totalWeightKg <= 1.5) return 10;
  if (totalWeightKg <= 2) return 15;
  const extraSteps = Math.ceil((totalWeightKg - 2) / 0.8);
  return 15 + extraSteps * 5;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "You must be logged in to check out." }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Client scoped to the logged in customer, used only to confirm who they are.
    const supabaseClient = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_ANON_KEY") ?? "",
      { global: { headers: { Authorization: authHeader } } }
    );

    const { data: { user }, error: userError } = await supabaseClient.auth.getUser();

    if (userError || !user) {
      return new Response(JSON.stringify({ error: "You must be logged in to check out." }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const body = await req.json();
    const cartItems = body.cart_items;
    const deliveryMethod = body.delivery_method;
    const shippingAddress = body.shipping_address;
    const phone = body.phone;
    const notes = body.customer_notes || "";
    const attributionInput = body?.attribution && typeof body.attribution === "object"
      ? body.attribution
      : {};
    const utmSource = cleanAttribution(attributionInput.utm_source, 100);
    const utmMedium = cleanAttribution(attributionInput.utm_medium, 100);
    const utmCampaign = cleanAttribution(attributionInput.utm_campaign, 120);

    if (!Array.isArray(cartItems) || cartItems.length === 0) {
      return new Response(JSON.stringify({ error: "Your cart is empty." }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Service role client, bypasses RLS so we can read live prices and write the order safely.
    const serviceClient = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""
    );

    const ids = [...new Set(cartItems.map((item: any) => item.id))];

    const { data: liveProducts, error: productsError } = await serviceClient
      .from("products")
      .select("id, name, price, stock, weight_kg")
      .in("id", ids);

    if (productsError || !liveProducts) {
      return new Response(JSON.stringify({ error: "Could not verify your cart items." }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    let subtotal = 0;
    let totalWeight = 0;
    const validItems: any[] = [];
    const lineItems: any[] = [];

    for (const item of cartItems) {
      const live = liveProducts.find((p: any) => p.id === item.id);
      if (!live || live.stock <= 0) continue;

      const qty = Math.min(item.quantity, live.stock);
      if (qty <= 0) continue;

      subtotal += live.price * qty;
      totalWeight += (live.weight_kg || 0.5) * qty;

      validItems.push({
        product_id: live.id,
        name: live.name,
        price: live.price,
        quantity: qty,
        size: item.size || null,
        color: item.color || null,
      });

      lineItems.push({
        price_data: {
          currency: "usd",
          product_data: { name: live.name },
          unit_amount: Math.round(live.price * 100),
        },
        quantity: qty,
      });
    }

    if (validItems.length === 0) {
      return new Response(JSON.stringify({ error: "None of your cart items are currently available." }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const shipping = deliveryMethod === "pickup" ? 0 : calculateShipping(totalWeight);

    if (shipping > 0) {
      lineItems.push({
        price_data: {
          currency: "usd",
          product_data: { name: "Shipping" },
          unit_amount: Math.round(shipping * 100),
        },
        quantity: 1,
      });
    }

    const total = subtotal + shipping;

    const { data: orderRow, error: orderError } = await serviceClient
      .from("orders")
      .insert({
        user_id: user.id,
        status: "pending",
        payment_status: "unpaid",
        total: total,
        shipping_address: shippingAddress,
        delivery_method: deliveryMethod,
        phone: phone,
        customer_notes: notes,
        customer_email: user.email,
        utm_source: utmSource,
        utm_medium: utmMedium,
        utm_campaign: utmCampaign,
      })
      .select()
      .single();

    if (orderError) {
      return new Response(JSON.stringify({ error: orderError.message }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const orderItemsPayload = validItems.map((item) => ({
      order_id: orderRow.id,
      product_id: item.product_id,
      quantity: item.quantity,
      price: item.price,
      size: item.size,
      color: item.color,
    }));

    const { error: itemsError } = await serviceClient
      .from("order_items")
      .insert(orderItemsPayload);

    if (itemsError) {
      return new Response(JSON.stringify({ error: itemsError.message }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY") ?? "", {
      apiVersion: "2024-06-20",
    });

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      payment_method_types: ["card"],
      line_items: lineItems,
      customer_email: user.email,
      success_url: `${SITE_URL}order-confirmation.html?order_id=${orderRow.id}&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${SITE_URL}checkout.html?cancelled=1`,
      metadata: { order_id: orderRow.id },
    });

    await serviceClient
      .from("orders")
      .update({ stripe_session_id: session.id })
      .eq("id", orderRow.id);

    return new Response(JSON.stringify({ url: session.url }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  } catch (err) {
    return new Response(JSON.stringify({ error: err.message || "Something went wrong starting payment." }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});