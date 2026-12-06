"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import TopBar from "@/components/TopBar";
import { supabase } from "@/lib/supabase";
import { useToast } from "@/components/Toast";
import QuickProductCreate from "@/components/QuickProductCreate";
import type { TablesUpdate, TablesInsert } from "@/lib/database.types";
import ConfirmDialog, { type ConfirmRequest } from "@/components/ConfirmDialog";
import { ArrowLeft, Plus, Trash2, CheckCircle2, Truck, Upload, X, Sparkles, Copy, ChevronDown, ChevronUp, Repeat2 } from "lucide-react";

interface Alloc {
  id: string;
  demand_line_id: string;
  vendor_id: string | null;
  vendor_label: string | null;
  order_qty: number;
  unit_price: number | null;
  status: string;
  shipped_qty: number | null;
  note: string | null;
  vendor: { name: string } | null;
}
interface Demand {
  id: string;
  raw_name: string;
  product_id: string | null;
  product: { name: string; spec: string | null; supply_price: number | null } | null;
  required_qty: number;
  unit_label: string | null;
  purpose: string | null;
  sort_order: number | null;
  supply_price: number | null;
  sourcing_allocations: Alloc[];
}
interface Job {
  id: string;
  title: string;
  requester: string | null;
  delivery_note: string | null;
  status: string;
  branch_id: string | null;
  created_at: string | null;
  branch: { name: string } | null;
  demand_lines: Demand[];
}
interface Vendor {
  id: string;
  name: string;
  shipping_fee?: number | null;
  free_shipping_min?: number | null;
  shipping_policy?: string | null;
}
interface VendorOption {
  vendor_id: string;
  vendor_name: string;
  price: number | null;
  available: boolean;
}
interface Settlement {
  id: string;
  vendor_id: string | null;
  vendor_label: string | null;
  shipping_fee: number;
  settled: boolean;
  order_id: string | null;
}
// 거래처별 정산 묶음(발주건 전체의 할당을 거래처로 모음)
interface VendorItem {
  allocId: string;
  name: string;
  unit: string | null;
  qty: number;
  orderQty: number;
  price: number | null;
  status: string;
}
interface VendorGroup {
  key: string;
  vendor_id: string | null;
  vendor_label: string | null;
  name: string;
  policy: string;
  freeMin: number;
  flatFee: number;
  subtotal: number;
  allocs: Alloc[];
  items: VendorItem[];
}

// ===== 동점 최저가 고르기 =====
// 최저가가 같은 거래처가 둘 이상이면 자동 배정이 임의로 한 곳을 집는다. 직접 고르게 한다.
function TieBreaker({
  options,
  allocs,
  onPick,
}: {
  options: VendorOption[];
  allocs: Alloc[];
  onPick: (o: VendorOption) => void;
}) {
  const usable = options.filter((o) => o.available && o.price != null);
  if (usable.length < 2) return null;
  const min = Math.min(...usable.map((o) => o.price as number));
  const tied = usable.filter((o) => o.price === min);
  if (tied.length < 2) return null;

  const currentId = allocs[0]?.vendor_id ?? null;

  return (
    <div className="text-xs" onClick={(e) => e.stopPropagation()}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 font-medium">
          최저가 같은 곳 {tied.length}군데
        </span>
        <span className="text-gray-500">{min.toLocaleString()}원 —</span>
        {tied.map((o) => {
          const active = o.vendor_id === currentId;
          return (
            <button
              key={o.vendor_id}
              type="button"
              onClick={() => onPick(o)}
              disabled={active}
              className={`px-2 py-1 rounded-md border ${
                active
                  ? "bg-blue-600 text-white border-blue-600 cursor-default"
                  : "bg-white border-gray-200 hover:bg-blue-50"
              }`}
            >
              {o.vendor_name}
              {active && " ✓"}
            </button>
          );
        })}
      </div>
      <p className="mt-1 text-[11px] text-gray-400">
        눌러서 배정을 바꿉니다. 배송비·출고 속도를 보고 고르세요.
      </p>
    </div>
  );
}

// ===== 품목 매칭 교체 =====
// 확보 관리에서 품목을 손으로 추가하면 제품이 안 붙는다. 여기서 다시 매칭한다.
function ProductMatch({
  demand,
  onMatch,
  onReprice,
}: {
  demand: Demand;
  onMatch: (productId: string | null) => void;
  onReprice: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const [hits, setHits] = useState<{ id: string; name: string; spec: string | null }[]>([]);
  const [searching, setSearching] = useState(false);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (!open) return;
    const q = term.trim();
    if (q.length < 2) {
      setHits([]);
      return;
    }
    let cancelled = false;
    const t = setTimeout(async () => {
      setSearching(true);
      // or() 는 괄호·쉼표를 문법으로 읽어서 값을 따옴표로 감싼다
      const safe = q.replace(/["\%]/g, "");
      const { data } = await supabase
        .from("products")
        .select("id, name, spec")
        .or(`name.ilike."%${safe}%",spec.ilike."%${safe}%"`)
        .order("name")
        .limit(20);
      if (cancelled) return;
      setHits(data || []);
      setSearching(false);
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [term, open]);

  const label = demand.product
    ? `${demand.product.name}${demand.product.spec ? ` ${demand.product.spec}` : ""}`
    : null;

  return (
    <div className="text-xs" onClick={(e) => e.stopPropagation()}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-gray-400">매칭 제품</span>
        {label ? (
          <span className="font-medium text-gray-900">{label}</span>
        ) : (
          <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 font-medium">매칭 필요</span>
        )}
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="px-2 py-1 border border-gray-200 rounded-md bg-white hover:bg-gray-50"
        >
          {open ? "닫기" : label ? "바꾸기" : "제품 찾기"}
        </button>
        {demand.product_id && demand.sourcing_allocations.length > 0 && (
          <button
            type="button"
            onClick={onReprice}
            className="px-2 py-1 border border-gray-200 rounded-md bg-white hover:bg-gray-50"
            title="배정된 거래처 단가를 이 제품의 등록 단가로 다시 잡습니다"
          >
            단가 다시 잡기
          </button>
        )}
      </div>

      {demand.product_id && demand.sourcing_allocations.length > 0 && (
        <p className="mt-1 text-[11px] text-amber-700">
          제품을 바꾸면 이미 잡힌 배정 단가는 그대로예요. 「단가 다시 잡기」를 눌러 맞춰주세요.
        </p>
      )}

      {open && (
        <div className="mt-2 p-2 bg-white border border-gray-200 rounded-lg space-y-2">
          <input
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            placeholder="품목명 검색 (두 글자 이상)"
            className="w-full px-2 py-1.5 border border-gray-200 rounded-md text-xs focus:ring-2 focus:ring-blue-500 outline-none"
          />
          {searching ? (
            <p className="text-[11px] text-gray-400 px-1">찾는 중...</p>
          ) : hits.length === 0 ? (
            <p className="text-[11px] text-gray-400 px-1">
              {term.trim().length < 2 ? "두 글자 이상 입력하세요" : "결과가 없어요."}
            </p>
          ) : (
            <ul className="max-h-48 overflow-auto divide-y divide-gray-100">
              {hits.map((h) => (
                <li key={h.id}>
                  <button
                    type="button"
                    onClick={() => {
                      onMatch(h.id);
                      setOpen(false);
                      setTerm("");
                    }}
                    className="w-full text-left px-2 py-1.5 hover:bg-blue-50 rounded"
                  >
                    <span className="font-medium text-gray-900">{h.name}</span>
                    {h.spec && <span className="text-gray-500"> {h.spec}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {!creating ? (
            <button
              type="button"
              onClick={() => setCreating(true)}
              className="block text-[11px] font-medium text-emerald-700 hover:text-emerald-900 px-1"
            >
              + 찾는 제품이 없으면 새로 등록
            </button>
          ) : (
            <QuickProductCreate
              defaultName={term.trim() || demand.raw_name}
              onCancel={() => setCreating(false)}
              onCreated={(p) => {
                onMatch(p.id);
                setCreating(false);
                setOpen(false);
                setTerm("");
              }}
            />
          )}
          {demand.product_id && (
            <button
              type="button"
              onClick={() => {
                onMatch(null);
                setOpen(false);
              }}
              className="text-[11px] text-gray-500 hover:text-red-600 px-1"
            >
              매칭 지우기
            </button>
          )}
        </div>
      )}
    </div>
  );
}

interface ReconcileRow {
  demand_line_id: string | null;
  product_id: string | null;
  matched_name: string | null;
  doc_name: string;
  qty: number;
  unit_price: number | null;
  edi_code: string | null;
  pack_size: number | null;
  pack_unit: string | null;
}

const STATUS: Record<string, { label: string; cls: string }> = {
  ordered: { label: "주문", cls: "bg-gray-100 text-gray-600" },
  shipped: { label: "출고완료", cls: "bg-emerald-100 text-emerald-700" },
  partial: { label: "부분출고", cls: "bg-amber-100 text-amber-700" },
  unavailable: { label: "출고불가", cls: "bg-red-100 text-red-700" },
};

function securedOf(a: Alloc): number {
  if (a.status === "shipped") return a.order_qty;
  if (a.status === "partial") return a.shipped_qty ?? 0;
  return 0;
}
// 병원에 알릴 사유. 빈 문자열이면 정상.
function reasonOf(d: Demand): string {
  const allocs = d.sourcing_allocations;
  const secured = allocs.reduce((s, a) => s + securedOf(a), 0);
  const ordered = allocs.reduce((s, a) => s + a.order_qty, 0);
  const hasShipped = allocs.some((a) => a.status === "shipped" || a.status === "partial");
  const allUnavail = allocs.length > 0 && allocs.every((a) => a.status === "unavailable");
  if (allUnavail) return "재고 없음";
  if (hasShipped && secured < d.required_qty) return `부족 출고 (-${d.required_qty - secured})`;
  if (allocs.length === 0) return "거래처 배정 필요";
  if (ordered < d.required_qty) return `발주 부족 (-${d.required_qty - ordered})`;
  return "";
}
// 배정이 덜 끝난 품목의 이유. 빈 문자열이면 배정 완료.
// 제품 매칭 → 거래처 배정 → 필요수량만큼 발주, 셋 다 돼야 완료로 본다.
function pendingOf(d: Demand): string {
  if (!d.product) return "매칭 필요";
  const live = d.sourcing_allocations.filter((a) => a.status !== "unavailable");
  if (d.sourcing_allocations.length > 0 && live.length === 0) return "재고 없음 · 재배정 필요";
  if (live.length === 0) return "거래처 배정 필요";
  const ordered = live.reduce((s, a) => s + a.order_qty, 0);
  if (ordered < d.required_qty) return `발주 부족 (-${d.required_qty - ordered})`;
  return "";
}
// 정산 금액 기준 수량: 출고 확정 전(주문)이면 발주수량, 확정 후엔 실제 출고수량
// 거래처에 '발주할' 수량 — 거래처 카드 표시와 발주서 복사에 쓴다.
// '주문' 상태도 발주는 하는 것이니 전량으로 센다. 장부 기준과 헷갈리면 안 된다.
function orderQtyOf(a: Alloc): number {
  if (a.status === "partial") return a.shipped_qty ?? 0;
  if (a.status === "unavailable") return 0;
  return a.order_qty;
}

// 장부(주문 내역)에 '올릴' 수량 — 실제로 확보된 것만.
// '주문'은 아직 확정이 아니라 0이다. 위쪽 '확보' 숫자(securedOf)와 기준이 같다.
// 예전엔 '주문'도 전량으로 쳐서, 출고확인서에 없던 품목까지 매입·매출로 잡혔다.
function billedQty(a: Alloc): number {
  if (a.status === "shipped") return a.order_qty;
  if (a.status === "partial") return a.shipped_qty ?? 0;
  return 0;
}
// 부가세 분해. 매입가는 부가세 포함, 납품가는 부가세 별도로 잡는다.
// 마진은 공급가액끼리 뺀 값(공급가액 - 매입공급가액) — 주문 내역 화면의 "마진(공급가액 기준)"과 같은 기준이다.
function vatOf(totalPurchase: number, totalSupply: number) {
  const purchaseSupply = Math.round(totalPurchase / 1.1);
  const supplyVat = Math.round(totalSupply * 0.1);
  return {
    totalPurchase,
    purchaseSupply,
    purchaseVat: totalPurchase - purchaseSupply,
    totalSupply,
    supplyVat,
    billed: totalSupply + supplyVat,
    margin: totalSupply - purchaseSupply,
  };
}
const won = (n: number) => `${Math.round(n).toLocaleString()}원`;
// 발주건의 "주문 날짜" 기본값: 제목에 적힌 날짜(2026-09-15 / 9-15 둘 다) → 만든 날 → 오늘.
// 제목에 월-일만 적는 습관이 있어서 연도는 만든 날에서 가져온다.
function guessOrderDate(title?: string | null, createdAt?: string | null): string {
  const base = (createdAt ?? new Date().toISOString()).slice(0, 10);
  const t = (title ?? "").trim();
  const full = t.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  const md = full ? null : t.match(/(?:^|[^\d])(\d{1,2})[-.](\d{1,2})(?!\d)/);
  const p = (y: string, m: string, d: string) =>
    `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  if (full) return p(full[1], full[2], full[3]);
  if (md) {
    const m = Number(md[1]), d = Number(md[2]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) return p(base.slice(0, 4), md[1], md[2]);
  }
  return base;
}
// 규칙형 거래처 자동 배송비: 소계가 무료기준 이상이면 0, 아니면 정액
function autoShip(g: { policy: string; freeMin: number; flatFee: number; subtotal: number }): number {
  if (g.policy !== "auto") return 0;
  if (g.freeMin > 0 && g.subtotal >= g.freeMin) return 0;
  return g.flatFee || 0;
}

export default function SourcingDetailPage() {
  const { id } = useParams<{ id: string }>();
  const toast = useToast();
  const [job, setJob] = useState<Job | null>(null);
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [vendorOptions, setVendorOptions] = useState<Record<string, VendorOption[]>>({});
  const [settlements, setSettlements] = useState<Settlement[]>([]);
  const [reconcileFor, setReconcileFor] = useState<VendorGroup | null>(null);
  // 완료 처리 중인 거래처(연타 방지). ref 는 즉시 반영돼 같은 클릭 묶음도 막는다.
  const [completing, setCompleting] = useState<Set<string>>(new Set());
  // 주문 내역에 찍힐 날짜. 발주건 날짜를 기본으로 두되 완료 전에 바꿀 수 있다.
  const [orderDate, setOrderDate] = useState("");
  const completingRef = useRef<Set<string>>(new Set());
  const [expandedRows, setExpandedRows] = useState<Set<string>>(new Set());
  const lineTableRef = useRef<HTMLDivElement>(null);
  const jumpToLine = (id: string) => {
    setExpandedRows((prev) => new Set(prev).add(id));
    requestAnimationFrame(() =>
      document.getElementById(`line-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" })
    );
  };
  const toggleExpand = (id: string) => {
    setExpandedRows((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  };
  const [loading, setLoading] = useState(true);
  // 삭제 확인창(품목·배정 공용)
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const runConfirm = async (fn: () => Promise<void>) => {
    setConfirmBusy(true);
    try {
      await fn();
      setConfirmReq(null);
    } finally {
      setConfirmBusy(false);
    }
  };

  // 거래처 일괄배정용 선택 상태
  const [selectedLines, setSelectedLines] = useState<Set<string>>(new Set());
  const [bulkVendor, setBulkVendor] = useState("");
  const toggleSelect = (lineId: string) => {
    setSelectedLines((s) => {
      const n = new Set(s);
      if (n.has(lineId)) n.delete(lineId);
      else n.add(lineId);
      return n;
    });
  };

  // 품목(수요줄) 추가 폼
  const [newName, setNewName] = useState("");
  const [newQty, setNewQty] = useState("1");
  const [newUnit, setNewUnit] = useState("개");
  const [newPurpose, setNewPurpose] = useState("");

  const fetchJob = useCallback(async () => {
    const { data } = await supabase
      .from("sourcing_jobs")
      .select(
        "id, title, requester, delivery_note, status, branch_id, created_at, branch:branches(name), demand_lines(id, raw_name, product_id, supply_price, product:products(name, spec, supply_price), required_qty, unit_label, purpose, sort_order, sourcing_allocations(id, demand_line_id, vendor_id, vendor_label, order_qty, unit_price, status, shipped_qty, note, vendor:vendors(name)))"
      )
      .eq("id", id)
      .single();
    if (data) {
      const j = data as unknown as Job;
      j.demand_lines = (j.demand_lines || []).sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
      setJob(j);
      setOrderDate((prev) => prev || guessOrderDate(j.title, j.created_at));

      supabase
        .from("sourcing_settlements")
        .select("id, vendor_id, vendor_label, shipping_fee, settled, order_id")
        .eq("job_id", id)
        .then(({ data: stl }) => setSettlements((stl as Settlement[]) || []));

      // 매칭된 품목의 거래처 옵션(주문가능·최저가) 구성 — 동기화한 단가·공급상태 활용
      const productIds = Array.from(
        new Set(j.demand_lines.map((d) => d.product_id).filter((x): x is string => !!x))
      );
      if (productIds.length) {
        const [vpRes, vssRes] = await Promise.all([
          supabase
            .from("vendor_products")
            .select("product_id, vendor_id, unit_price, vendor:vendors(name)")
            .in("product_id", productIds),
          // 행이 남아 있어도 '품절'이 아니면 배정을 막지 않는다
          supabase
            .from("vendor_supply_status")
            .select("product_id, vendor_id")
            .eq("supply_status", "품절")
            .in("product_id", productIds),
        ]);
        const blocked = new Set(
          ((vssRes.data as { product_id: string; vendor_id: string }[]) || []).map(
            (s) => `${s.product_id}:${s.vendor_id}`
          )
        );
        const map: Record<string, VendorOption[]> = {};
        for (const r of (vpRes.data as unknown as {
          product_id: string;
          vendor_id: string;
          unit_price: number | null;
          vendor: { name: string } | null;
        }[]) || []) {
          (map[r.product_id] ||= []).push({
            vendor_id: r.vendor_id,
            vendor_name: r.vendor?.name ?? "?",
            price: r.unit_price,
            available: !blocked.has(`${r.product_id}:${r.vendor_id}`),
          });
        }
        for (const k in map)
          map[k].sort(
            (a, b) =>
              Number(b.available) - Number(a.available) ||
              (a.price ?? Infinity) - (b.price ?? Infinity)
          );
        setVendorOptions(map);
      } else {
        setVendorOptions({});
      }
    }
    setLoading(false);
  }, [id]);

  useEffect(() => {
    fetchJob();
    supabase
      .from("vendors")
      .select("id, name, shipping_fee, free_shipping_min, shipping_policy")
      .order("name")
      .then(({ data }) => setVendors((data as Vendor[]) || []));
  }, [fetchJob]);

  const addDemand = async () => {
    if (!newName.trim()) return toast.error("품목명을 입력하세요.");
    const sort = job?.demand_lines.length ?? 0;
    const { error } = await supabase.from("demand_lines").insert({
      job_id: id,
      raw_name: newName.trim(),
      required_qty: Number(newQty) || 0,
      unit_label: newUnit.trim() || null,
      purpose: newPurpose.trim() || null,
      sort_order: sort,
    });
    if (error) return toast.error(error.message);
    setNewName("");
    setNewQty("1");
    setNewUnit("개");
    setNewPurpose("");
    fetchJob();
  };

  const deleteDemand = async (demandId: string) => {
    const { error } = await supabase.from("demand_lines").delete().eq("id", demandId);
    if (error) return toast.error(error.message);
    toast.success("품목을 삭제했어요.");
    fetchJob();
  };

  // 품목을 지우면 그 품목에 붙은 거래처 배정도 같이 사라진다(DB cascade). 먼저 보여주고 확인받는다.
  const askDeleteDemand = (d: Demand) => {
    const allocs = d.sourcing_allocations ?? [];
    const details = [`품목: ${d.raw_name} (필요 ${d.required_qty}${d.unit_label ? ` ${d.unit_label}` : ""})`];
    for (const a of allocs) {
      details.push(`배정: ${a.vendor?.name ?? a.vendor_label ?? "미지정"} · 발주 ${a.order_qty}`);
    }
    const shipped = allocs.filter((a) => a.status === "shipped" || a.status === "partial").length;
    setConfirmReq({
      title: "이 품목을 삭제할까요?",
      message:
        allocs.length > 0
          ? `배정된 거래처 ${allocs.length}곳도 함께 삭제됩니다. 되돌릴 수 없습니다.`
          : "되돌릴 수 없습니다.",
      details,
      warning: shipped > 0 ? `이미 출고(부분출고 포함)된 배정이 ${shipped}건 있습니다.` : undefined,
      onConfirm: () => runConfirm(() => deleteDemand(d.id)),
    });
  };

  // 품목별 납품가(병원가) 덮어쓰기. 빈값이면 null → 품목마스터 기본값 사용.
  const updateDemandSupply = async (d: Demand, raw: string) => {
    const v = raw.trim() === "" ? null : Number(raw);
    if (v !== null && Number.isNaN(v)) return;
    if (v === (d.supply_price ?? null)) return;
    const { error } = await supabase.from("demand_lines").update({ supply_price: v }).eq("id", d.id);
    if (error) return toast.error(error.message);
    fetchJob();
  };

  // 품목을 다른 제품으로 매칭. 기존 배정 단가는 새 제품 기준이 아니므로 그대로 두고 화면에서 경고한다.
  const matchProduct = async (d: Demand, productId: string | null) => {
    const { error } = await supabase
      .from("demand_lines")
      .update({ product_id: productId, supply_price: null })
      .eq("id", d.id);
    if (error) return toast.error(error.message);
    toast.success(productId ? "제품을 다시 매칭했어요." : "매칭을 지웠어요.");
    fetchJob();
  };

  // 새로 매칭한 제품의 최저가로 배정 단가를 다시 잡는다
  const repriceAllocs = async (d: Demand) => {
    if (!d.product_id) return;
    const opts = (vendorOptions[d.product_id] ?? []).filter((o) => o.available && o.price != null);
    if (!opts.length) return toast.error("이 제품은 등록된 매입단가가 없어요.");
    const failed: string[] = [];
    for (const a of d.sourcing_allocations) {
      const hit = opts.find((o) => o.vendor_id === a.vendor_id);
      if (!hit) {
        failed.push(a.vendor?.name ?? a.vendor_label ?? "미지정");
        continue;
      }
      const { error } = await supabase
        .from("sourcing_allocations")
        .update({ unit_price: hit.price, updated_at: new Date().toISOString() })
        .eq("id", a.id);
      if (error) failed.push(a.vendor?.name ?? "?");
    }
    if (failed.length) toast.error(`단가를 못 잡은 거래처: ${failed.join(", ")}. 거래처를 바꾸거나 직접 넣어주세요.`);
    else toast.success("배정 단가를 새 제품 기준으로 맞췄어요.");
    fetchJob();
  };

  // 병원용 변경 내역(거래처·단가 제외) 텍스트를 클립보드로
  const copyForHospital = async () => {
    if (!job) return;
    const rows: string[][] = [["주문 제품", "주문 수량", "배송 제품", "배송 수량", "사유"]];
    for (const d of job.demand_lines) {
      const secured = d.sourcing_allocations.reduce((s, a) => s + securedOf(a), 0);
      const reason = reasonOf(d);
      const productLabel = d.product
        ? `${d.product.name}${d.product.spec ? ` ${d.product.spec}` : ""}`
        : d.raw_name;
      const orderQty = `${d.required_qty}${d.unit_label ? ` ${d.unit_label}` : ""}`;
      const showShipped = reason !== "재고 없음";
      rows.push([
        d.raw_name,
        orderQty,
        showShipped ? productLabel : "—",
        showShipped ? String(secured) : "—",
        reason,
      ]);
    }
    const text = rows.map((r) => r.join("\t")).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`병원용 변경 내역 ${rows.length - 1}건 복사됨`);
    } catch {
      toast.error("복사 실패 — 표를 직접 선택해 복사하세요.");
    }
  };

  const addAlloc = async (demandId: string, payload: { vendor_id: string | null; vendor_label: string | null; order_qty: number; unit_price: number | null }) => {
    const { error } = await supabase.from("sourcing_allocations").insert({
      demand_line_id: demandId,
      vendor_id: payload.vendor_id,
      vendor_label: payload.vendor_label,
      order_qty: payload.order_qty,
      unit_price: payload.unit_price,
      status: "ordered",
    });
    if (error) return toast.error(error.message);
    fetchJob();
  };

  // 선택한 여러 품목에 거래처를 한 번에 배정(수량=필요수량, 단가=거래처 추천가 자동)
  const bulkAssignVendor = async () => {
    if (!bulkVendor || !job) return;
    const v = vendors.find((x) => x.id === bulkVendor);
    if (!v) return;
    const ids = Array.from(selectedLines);
    if (ids.length === 0) return;
    const rows = ids.map((did) => {
      const d = job.demand_lines.find((x) => x.id === did);
      const price = d?.product_id
        ? (vendorOptions[d.product_id] ?? []).find((o) => o.vendor_id === bulkVendor)?.price ?? null
        : null;
      return {
        demand_line_id: did,
        vendor_id: bulkVendor,
        vendor_label: null,
        order_qty: d?.required_qty ?? 0,
        unit_price: price,
        status: "ordered",
      };
    });
    const { error } = await supabase.from("sourcing_allocations").insert(rows);
    if (error) return toast.error(error.message);
    toast.success(`${rows.length}개 품목을 ${v.name}에 배정했어요. 수량·단가는 개별 수정 가능.`);
    setSelectedLines(new Set());
    setBulkVendor("");
    fetchJob();
  };

  const updateAlloc = async (allocId: string, patch: TablesUpdate<"sourcing_allocations">) => {
    const { error } = await supabase
      .from("sourcing_allocations")
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq("id", allocId);
    if (error) return toast.error(error.message);
    fetchJob();
  };

  const deleteAlloc = async (allocId: string) => {
    const { error } = await supabase.from("sourcing_allocations").delete().eq("id", allocId);
    if (error) return toast.error(error.message);
    toast.success("배정을 삭제했어요.");
    fetchJob();
  };

  const askDeleteAlloc = (d: Demand, a: Alloc) => {
    setConfirmReq({
      title: "이 거래처 배정을 삭제할까요?",
      message: "품목은 남고 이 배정만 사라집니다. 되돌릴 수 없습니다.",
      details: [
        `품목: ${d.raw_name}`,
        `거래처: ${a.vendor?.name ?? a.vendor_label ?? "미지정"}`,
        `발주 ${a.order_qty}${a.unit_price != null ? ` · 단가 ${a.unit_price.toLocaleString()}원` : ""}`,
      ],
      warning:
        a.status === "shipped" || a.status === "partial"
          ? "이미 출고 처리된 배정입니다. 정산 금액이 함께 바뀝니다."
          : undefined,
      onConfirm: () => runConfirm(() => deleteAlloc(a.id)),
    });
  };

  // 거래처 "바꾸기" — 기존 배정 줄을 고른 거래처로 갈아끼운다(새로 만들지 않는다).
  const replaceAlloc = async (
    allocId: string,
    payload: { vendor_id: string | null; vendor_label: string | null; order_qty: number; unit_price: number | null }
  ) => {
    const { error } = await supabase
      .from("sourcing_allocations")
      .update({ ...payload, updated_at: new Date().toISOString() })
      .eq("id", allocId);
    if (error) return toast.error(error.message);
    toast.success("거래처를 바꿨어요.");
    fetchJob();
  };

  const onStatusChange = (a: Alloc, status: string) => {
    if (status === "shipped") updateAlloc(a.id, { status, shipped_qty: a.order_qty });
    // 0 으로 두면 그 품목이 거래처 카드·발주서에서 0개가 돼 사라진 것처럼 보인다.
    // 발주수량을 채워두고 실제 받은 수량으로 줄이게 한다.
    else if (status === "partial") updateAlloc(a.id, { status, shipped_qty: a.shipped_qty || a.order_qty });
    else updateAlloc(a.id, { status, shipped_qty: 0 });
  };

  const settlementOf = (g: VendorGroup) =>
    settlements.find((s) => (g.vendor_id ? s.vendor_id === g.vendor_id : s.vendor_label === g.vendor_label));

  const upsertSettlement = async (g: VendorGroup, patch: { shipping_fee?: number; settled?: boolean }) => {
    const existing = settlementOf(g);
    if (existing) {
      const { error } = await supabase
        .from("sourcing_settlements")
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq("id", existing.id);
      if (error) return toast.error(error.message);
    } else {
      const { error } = await supabase.from("sourcing_settlements").insert({
        job_id: id,
        vendor_id: g.vendor_id,
        vendor_label: g.vendor_id ? null : g.vendor_label,
        shipping_fee: patch.shipping_fee ?? 0,
        settled: patch.settled ?? false,
      });
      if (error) return toast.error(error.message);
    }
    fetchJob();
  };

  const orderDateOf = (): string => guessOrderDate(job?.title, job?.created_at);
  const nextOrderNumber = async (): Promise<string> => {
    const { data, error } = await supabase.rpc("next_order_number");
    if (!error && typeof data === "string") return data;
    const { data: maxOrder } = await supabase
      .from("orders")
      .select("order_number")
      .order("order_number", { ascending: false })
      .limit(1);
    let n = 0;
    const m = maxOrder?.[0]?.order_number?.match(/ORD-\d{4}-(\d+)/);
    if (m) n = parseInt(m[1]);
    return `ORD-${new Date().getFullYear()}-${String(n + 1).padStart(4, "0")}`;
  };

  // 거래처 "완료" → 주문 내역(orders/order_items)에 반영, "완료 취소" → 제거.
  // toast/refetch 없이 DB만 처리(applyReconcile 와 완료 버튼이 공유). 최신 할당을 다시 읽어 실제 수량으로 구성.
  // 의약품은 거래처 배정·발주까지만 쓰고 장부에는 올리지 않는다. 뺀 줄 수를 돌려준다.
  const writeVendorOrder = async (g: VendorGroup, complete: boolean, fee: number) => {
    let skippedYakpum = 0;
    let writtenLines = 0;
    // 화면에 들고 있는 값이 아니라 DB에서 다시 읽는다.
    // 완료 버튼이 연달아 눌리면 화면 값은 아직 비어 있어서 "이전 주문 없음"으로 판단하고
    // 지우지 않은 채 새 주문을 또 만든다(실제로 2026-08-18 에 같은 주문이 3건 생겼다).
    const base = supabase.from("sourcing_settlements").select("id, order_id").eq("job_id", id);
    const { data: freshRows } = await (g.vendor_id
      ? base.eq("vendor_id", g.vendor_id)
      : g.vendor_label
      ? base.eq("vendor_label", g.vendor_label)
      : base.is("vendor_label", null));
    const fresh = (freshRows as { id: string; order_id: string | null }[] | null) ?? [];
    // 주문이 붙어 있는 행을 우선(그 주문을 지워야 한다)
    const existing = fresh.find((r) => r.order_id) ?? fresh[0] ?? null;

    // 이전에 생성한 주문이 있으면 먼저 제거(order_items 는 ON DELETE CASCADE).
    // 지우기가 실패했는데 그냥 넘어가면 옛 주문이 장부에 남은 채 새 주문이 또 생긴다.
    if (existing?.order_id) {
      const { error: dErr } = await supabase.from("orders").delete().eq("id", existing.order_id);
      if (dErr) throw dErr;
    }

    let newOrderId: string | null = null;
    if (complete) {
      const { data: dls } = await supabase
        .from("demand_lines")
        .select(
          "id, raw_name, product_id, supply_price, product:products(name, spec, category, supply_price, edi_code), sourcing_allocations(id, vendor_id, vendor_label, order_qty, unit_price, status, shipped_qty)"
        )
        .eq("job_id", id);
      type DRow = {
        raw_name: string;
        product_id: string | null;
        supply_price: number | null;
        product: { name: string; spec: string | null; category: string | null; supply_price: number | null; edi_code: string | null } | null;
        sourcing_allocations: Alloc[];
      };
      const lineItems: TablesInsert<"order_items">[] = [];
      let category = "양방";
      for (const d of ((dls as unknown as DRow[]) || [])) {
        // 의약품은 매입·매출·마진 집계에 섞이면 안 된다. 발주까지만 쓰고 장부에선 뺀다.
        if (d.product?.category === "의약품") {
          const here = (d.sourcing_allocations || []).some(
            (a) => (g.vendor_id ? a.vendor_id === g.vendor_id : a.vendor_label === g.vendor_label) && billedQty(a) > 0
          );
          if (here) skippedYakpum++;
          continue;
        }
        for (const a of d.sourcing_allocations || []) {
          const inGroup = g.vendor_id ? a.vendor_id === g.vendor_id : a.vendor_label === g.vendor_label;
          if (!inGroup) continue;
          const qty = billedQty(a);
          if (qty <= 0) continue;
          if (d.product?.category) category = d.product.category;
          // 거래명세서가 " ㅡ " 로 품목명/규격을 나누므로 저장할 때 구분자를 넣는다
          const label = d.product ? `${d.product.name}${d.product.spec ? ` ㅡ ${d.product.spec}` : ""}` : d.raw_name;
          const price = a.unit_price ?? 0;
          const supply = d.supply_price ?? d.product?.supply_price ?? 0; // 품목별 덮어쓰기 우선, 없으면 품목마스터
          const v = vatOf(qty * price, qty * supply);
          lineItems.push({
            order_id: "",
            product_id: d.product_id,
            vendor_id: g.vendor_id,
            raw_product_name: label,
            edi_code: d.product?.edi_code ?? null,
            quantity: qty,
            purchase_price: price,
            total_purchase: v.totalPurchase,
            purchase_supply: v.purchaseSupply,
            purchase_vat: v.purchaseVat,
            supply_price: supply,
            total_supply: v.totalSupply,
            supply_vat: v.supplyVat,
            billed_amount: v.billed,
            margin: v.margin,
          });
        }
      }
      // 배송비는 매입만 있고 납품가 0 → 마진은 매입 공급가액만큼 마이너스.
      // 마이너스(할인)도 줄을 만든다. 예전엔 0 초과만 넣어서 할인이 주문 내역에서 사라졌다.
      // 의약품만 있는 발주는 품목 줄이 없다. 배송비만 달랑 있는 주문이 생기지 않게 막는다.
      if (fee !== 0 && lineItems.length > 0) {
        const v = vatOf(fee, 0);
        lineItems.push({
          order_id: "",
          product_id: null,
          vendor_id: g.vendor_id,
          raw_product_name: "배송비",
          quantity: 1,
          purchase_price: fee,
          total_purchase: v.totalPurchase,
          purchase_supply: v.purchaseSupply,
          purchase_vat: v.purchaseVat,
          supply_price: 0,
          total_supply: 0,
          supply_vat: 0,
          billed_amount: 0,
          margin: v.margin,
        });
      }
      writtenLines = lineItems.length;
      if (lineItems.length > 0) {
        const sum = (k: keyof (typeof lineItems)[number]) =>
          lineItems.reduce((s, it) => s + ((it[k] as number | null) ?? 0), 0);
        const totalPurchase = sum("total_purchase");
        const totalSupply = sum("total_supply");
        const { data: ord, error: oErr } = await supabase
          .from("orders")
          .insert({
            order_number: await nextOrderNumber(),
            branch_id: job?.branch_id ?? null,
            order_date: orderDate || orderDateOf(),
            status: "완료",
            category,
            vendor_name: g.name,
            total_purchase_amount: totalPurchase,
            total_purchase_supply: sum("purchase_supply"),
            total_supply_amount: totalSupply,
            total_supply_vat: sum("supply_vat"),
            total_billed: sum("billed_amount"),
            total_margin: sum("margin"),
            note: `소싱 자동 반영${job?.title ? ` · ${job.title}` : ""}`,
          })
          .select("id")
          .single();
        if (oErr || !ord) throw oErr ?? new Error("주문 생성 실패");
        newOrderId = ord.id;
        const { error: iErr } = await supabase
          .from("order_items")
          .insert(lineItems.map((it) => ({ ...it, order_id: newOrderId! })));
        if (iErr) {
          // 품목 없이 합계만 든 주문이 장부에 남지 않게 되돌린다
          await supabase.from("orders").delete().eq("id", newOrderId);
          throw iErr;
        }
      }
    }

    // 올린 게 하나도 없으면(전부 '주문' 상태) 완료로 잠그지 않는다. 잠그면 카드에서 고칠 수가 없다.
    // 의약품만 있는 발주는 원래 장부에 안 올리므로 완료로 둔다.
    const settled = complete && (writtenLines > 0 || skippedYakpum > 0);
    const patch = { settled, order_id: newOrderId, shipping_fee: fee, updated_at: new Date().toISOString() };
    const saveSettlement = async () => {
      if (existing) {
        const { error } = await supabase.from("sourcing_settlements").update(patch).eq("id", existing.id);
        if (error) throw error;
        return;
      }
      const { error } = await supabase.from("sourcing_settlements").insert({
        job_id: id,
        vendor_id: g.vendor_id,
        vendor_label: g.vendor_id ? null : g.vendor_label,
        shipping_fee: fee,
        settled,
        order_id: newOrderId,
      });
      if (!error) return;
      // 배송비 칸 저장(blur)이 같은 순간 행을 먼저 만들었으면 그 행을 고친다
      if (error.code !== "23505") throw error;
      const again = supabase.from("sourcing_settlements").update(patch).eq("job_id", id);
      const { error: uErr } = await (g.vendor_id
        ? again.eq("vendor_id", g.vendor_id)
        : again.is("vendor_id", null).eq("vendor_label", g.vendor_label ?? ""));
      if (uErr) throw uErr;
    };
    try {
      await saveSettlement();
    } catch (e) {
      // 정산 행에 연결 못 한 주문은 아무도 못 지운다. 장부에 남기지 않는다.
      if (newOrderId) await supabase.from("orders").delete().eq("id", newOrderId);
      throw e;
    }
    return { skipped: skippedYakpum, written: writtenLines, settled };
  };

  // 완료 버튼 핸들러(피드백 + 새로고침 포함).
  // 처리 중인 거래처는 다시 못 누르게 잠근다 — 연타로 주문이 여러 건 생기는 걸 막는 1차 방어.
  const toggleComplete = async (g: VendorGroup, complete: boolean, fee: number) => {
    const key = g.vendor_id ?? g.vendor_label ?? "";
    if (completingRef.current.has(key)) return;
    completingRef.current.add(key);
    setCompleting(new Set(completingRef.current));
    try {
      const r = await writeVendorOrder(g, complete, fee);
      const yak = r.skipped ? ` 의약품 ${r.skipped}건은 장부에 올리지 않았어요.` : "";
      if (!complete) toast.success(`${g.name} 완료를 취소했어요.`);
      // 전부 '주문' 상태면 올릴 게 없다. 올렸다고 하면 안 된다.
      else if (r.written === 0 && !r.settled)
        toast.error(`${g.name} — 주문 내역에 올릴 게 없어 완료하지 않았어요. 품목 상태를 '출고완료'로 바꾸고 다시 눌러주세요.`);
      else if (r.written === 0) toast.success(`${g.name} 완료 — 장부에 올릴 줄은 없어요.${yak}`);
      else toast.success(`${g.name} 완료 — ${r.written}줄 올렸어요.${yak}`);
      fetchJob();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "처리 중 오류");
    } finally {
      completingRef.current.delete(key);
      setCompleting(new Set(completingRef.current));
    }
  };

  // 거래처 카드에서 품목별로 상태를 바꾼다. 카드는 배정 id 만 들고 있다.
  const setAllocStatus = (allocId: string, status: string) => {
    const a = (job?.demand_lines ?? [])
      .flatMap((d) => d.sourcing_allocations || [])
      .find((x) => x.id === allocId);
    if (a) onStatusChange(a, status);
  };

  // 품목을 하나씩 바꾸지 않고 이 거래처의 '주문' 상태를 한 번에 '출고완료'로 찍는다.
  // 부분출고·출고불가는 일부러 그렇게 둔 것이라 건드리지 않는다.
  const markAllShipped = async (g: VendorGroup) => {
    const ids = (job?.demand_lines ?? []).flatMap((d) =>
      (d.sourcing_allocations || [])
        .filter((a) => (g.vendor_id ? a.vendor_id === g.vendor_id : a.vendor_label === g.vendor_label))
        .filter((a) => a.status === "ordered")
        .map((a) => a.id)
    );
    if (!ids.length) return toast.info("'주문' 상태인 품목이 없어요.");
    const { error } = await supabase
      .from("sourcing_allocations")
      .update({ status: "shipped", updated_at: new Date().toISOString() })
      .in("id", ids);
    if (error) return toast.error(error.message);
    toast.success(`${g.name} 품목 ${ids.length}건을 출고완료로 바꿨어요.`);
    fetchJob();
  };

  // 출고확인서 분석 결과를 거래처별 할당에 반영(출고수량·단가·상태) + 배송비 정산
  const applyReconcile = async (g: VendorGroup, rawRows: ReconcileRow[], shippingFee: number) => {
    // 완료 버튼과 같은 잠금을 쓴다. 반영 연타나 카드 완료와 겹치면 주문이 두 건 생긴다.
    const key = g.vendor_id ?? g.vendor_label ?? "";
    if (completingRef.current.has(key)) return;
    completingRef.current.add(key);
    setCompleting(new Set(completingRef.current));
    // 명세서에 같은 품목이 두 줄(로트 둘 등)이면 수량을 더한다. 줄마다 덮어쓰면 마지막 줄 수량만 남는다.
    const merged = new Map<string, ReconcileRow>();
    const rows: ReconcileRow[] = [];
    for (const r of rawRows) {
      if (!r.demand_line_id) {
        rows.push(r);
        continue;
      }
      const prev = merged.get(r.demand_line_id);
      if (!prev) {
        const copy = { ...r };
        merged.set(r.demand_line_id, copy);
        rows.push(copy);
      } else {
        prev.qty = (Number(prev.qty) || 0) + (Number(r.qty) || 0);
        if (prev.unit_price == null) prev.unit_price = r.unit_price;
      }
    }
    try {
      for (const r of rows) {
        if (!r.demand_line_id) continue;
        const dline = job?.demand_lines.find((d) => d.id === r.demand_line_id);
        const existing = dline?.sourcing_allocations.find((a) =>
          g.vendor_id ? a.vendor_id === g.vendor_id : a.vendor_label === g.vendor_label
        );
        const qty = Number(r.qty) || 0;
        const status = qty <= 0 ? "unavailable" : existing && qty < existing.order_qty ? "partial" : "shipped";
        if (existing) {
          const patch: TablesUpdate<"sourcing_allocations"> = {
            unit_price: r.unit_price ?? existing.unit_price,
            status,
            shipped_qty: qty,
            updated_at: new Date().toISOString(),
          };
          if (status === "shipped" && qty > existing.order_qty) patch.order_qty = qty;
          const { error } = await supabase.from("sourcing_allocations").update(patch).eq("id", existing.id);
          if (error) throw error;
        } else if (qty > 0) {
          const { error } = await supabase.from("sourcing_allocations").insert({
            demand_line_id: r.demand_line_id,
            vendor_id: g.vendor_id,
            vendor_label: g.vendor_id ? null : g.vendor_label,
            order_qty: qty,
            unit_price: r.unit_price,
            status,
            shipped_qty: qty,
          });
          if (error) throw error;
        }
      }
      // 출고확인서 반영 = 이 거래처 완료 → 주문 내역(orders/order_items)에 누적
      const res = await writeVendorOrder(g, true, shippingFee);

      // 명세서에서 EDI/박스 정보가 잡혔으면 품목마스터의 빈 칸만 자동 채움(덮어쓰지 않음)
      const enriched = rows.filter((r) => r.product_id && (r.edi_code || r.pack_size != null || r.pack_unit));
      if (enriched.length) {
        const productIds = Array.from(new Set(enriched.map((r) => r.product_id!).filter((x): x is string => !!x)));
        const { data: existing } = await supabase
          .from("products")
          .select("id, edi_code, pack_size, pack_unit")
          .in("id", productIds);
        const byId = new Map(
          ((existing as { id: string; edi_code: string | null; pack_size: number | null; pack_unit: string | null }[]) ?? [])
            .map((p) => [p.id, p] as const)
        );
        let filled = 0;
        for (const r of enriched) {
          const cur = byId.get(r.product_id!);
          if (!cur) continue;
          const patch: TablesUpdate<"products"> = {};
          if (!cur.edi_code && r.edi_code) patch.edi_code = r.edi_code;
          if (cur.pack_size == null && r.pack_size != null) patch.pack_size = r.pack_size;
          if (!cur.pack_unit && r.pack_unit) patch.pack_unit = r.pack_unit;
          if (Object.keys(patch).length > 0) {
            await supabase.from("products").update(patch).eq("id", r.product_id!);
            filled++;
          }
        }
        if (filled > 0) toast.info(`품목마스터 ${filled}건 자동 보완(EDI·박스수량).`);
      }

      const yak = res.skipped ? ` 의약품 ${res.skipped}건은 장부에 올리지 않았어요.` : "";
      if (res.written > 0) toast.success(`출고확인서를 반영하고 주문 내역에 ${res.written}줄 올렸습니다.${yak}`);
      else if (res.settled) toast.success(`출고확인서를 반영했어요. 장부에 올릴 줄은 없어요.${yak}`);
      else toast.error("출고확인서는 반영했지만 출고된 품목이 없어 주문 내역에 올리지 않았어요.");
      setReconcileFor(null);
      fetchJob();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "반영 중 오류");
    } finally {
      completingRef.current.delete(key);
      setCompleting(new Set(completingRef.current));
    }
  };

  if (loading) {
    return (
      <>
        <TopBar title="확보 관리" />
        <div className="flex-1 flex items-center justify-center">
          <div className="animate-spin w-8 h-8 border-4 border-blue-500 border-t-transparent rounded-full" />
        </div>
      </>
    );
  }

  if (!job) {
    return (
      <>
        <TopBar title="확보 관리" />
        <div className="flex-1 flex flex-col items-center justify-center gap-3 text-gray-400">
          <p>발주건을 찾을 수 없습니다.</p>
          <Link href="/sourcing" className="text-blue-600 text-sm">
            목록으로
          </Link>
        </div>
      </>
    );
  }

  const totalRequired = job.demand_lines.reduce((s, d) => s + d.required_qty, 0);
  const totalSecured = job.demand_lines.reduce(
    (s, d) => s + d.sourcing_allocations.reduce((a, x) => a + securedOf(x), 0),
    0
  );

  // 거래처별 정산 묶음(발주건 전체의 할당을 거래처로 모음)
  const groupMap = new Map<string, VendorGroup>();
  for (const d of job.demand_lines) {
    for (const a of d.sourcing_allocations) {
      const key = a.vendor_id ? `v:${a.vendor_id}` : `l:${a.vendor_label ?? "미지정"}`;
      let g = groupMap.get(key);
      if (!g) {
        const vinfo = a.vendor_id ? vendors.find((v) => v.id === a.vendor_id) : undefined;
        g = {
          key,
          vendor_id: a.vendor_id,
          vendor_label: a.vendor_id ? null : a.vendor_label ?? "미지정",
          name: a.vendor?.name ?? a.vendor_label ?? "미지정",
          policy: vinfo?.shipping_policy ?? "later",
          freeMin: vinfo?.free_shipping_min ?? 0,
          flatFee: vinfo?.shipping_fee ?? 0,
          subtotal: 0,
          allocs: [],
          items: [],
        };
        groupMap.set(key, g);
      }
      const qty = orderQtyOf(a);
      g.subtotal += qty * (a.unit_price ?? 0);
      g.allocs.push(a);
      const label = d.product ? `${d.product.name}${d.product.spec ? ` ${d.product.spec}` : ""}` : d.raw_name;
      g.items.push({
        allocId: a.id,
        name: label,
        unit: d.unit_label,
        qty,
        orderQty: a.order_qty,
        price: a.unit_price,
        status: a.status,
      });
    }
  }
  const groups = Array.from(groupMap.values()).sort((x, y) => y.subtotal - x.subtotal);
  const shipOf = (g: VendorGroup) => {
    const s = settlementOf(g);
    return s ? s.shipping_fee : autoShip(g);
  };
  const jobItems = groups.reduce((s, g) => s + g.subtotal, 0);
  // 미완료 품목을 위로. 같은 그룹 안에서는 원래 순서(sort_order) 유지.
  const pendingLines = job.demand_lines
    .map((d) => ({ d, why: pendingOf(d) }))
    .filter((x) => x.why);
  const pendingIds = new Set(pendingLines.map((x) => x.d.id));
  const sortedLines = [
    ...job.demand_lines.filter((d) => pendingIds.has(d.id)),
    ...job.demand_lines.filter((d) => !pendingIds.has(d.id)),
  ];
  const lineTotal = job.demand_lines.length;
  const lineDone = lineTotal - pendingLines.length;
  const jobShip = groups.reduce((s, g) => s + shipOf(g), 0);

  return (
    <>
      <TopBar title={job.title} subtitle={`확보 ${totalSecured} / 필요 ${totalRequired}`} />
      <div className="flex-1 p-4 md:p-6 space-y-4 overflow-auto">
        <div className="flex items-center justify-between">
          <Link href="/sourcing" className="inline-flex items-center gap-1.5 text-sm text-gray-500 hover:text-gray-800">
            <ArrowLeft className="w-4 h-4" /> 목록
          </Link>
          <div className="text-xs text-gray-500 flex gap-3">
            {job.branch?.name && <span>지점 {job.branch.name}</span>}
            {job.requester && <span>요청처 {job.requester}</span>}
            {job.delivery_note && <span>배송 {job.delivery_note}</span>}
          </div>
        </div>

        {lineTotal > 0 && (
          <div
            className={`rounded-xl border px-4 py-3 ${
              pendingLines.length > 0 ? "bg-amber-50 border-amber-200" : "bg-emerald-50 border-emerald-200"
            }`}
          >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="text-sm font-bold text-gray-900">배정 현황</span>
              <span className="text-sm text-gray-700">
                총 <b>{lineTotal}</b>개 중 완료 <b className="text-emerald-700">{lineDone}</b>개 / 미완료{" "}
                <b className={pendingLines.length > 0 ? "text-amber-700" : "text-gray-500"}>{pendingLines.length}</b>개
              </span>
              {pendingLines.length > 0 ? (
                <button
                  onClick={() => lineTableRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
                  className="ml-auto text-xs text-amber-800 underline hover:text-amber-950"
                >
                  품목표로 이동
                </button>
              ) : (
                <span className="ml-auto text-xs text-emerald-700">모든 품목 배정 완료</span>
              )}
            </div>
            {pendingLines.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {pendingLines.map(({ d, why }) => (
                  <button
                    key={d.id}
                    onClick={() => jumpToLine(d.id)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white border border-amber-200 text-xs text-gray-800 hover:bg-amber-100"
                    title="눌러서 해당 품목으로 이동"
                  >
                    <span className="font-medium">{d.raw_name}</span>
                    <span className="text-[10px] text-amber-700">{why}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 거래처별 주문서 · 정산 — 거래처 가서 그대로 보고 주문 */}
        {groups.length > 0 && (
          <div className="bg-white rounded-xl border border-gray-200 p-4">
            <div className="flex flex-wrap items-center gap-2 mb-3">
              <Truck className="w-4 h-4 text-gray-500" />
              <h2 className="text-sm font-bold text-gray-900">거래처별 주문서</h2>
              <span className="text-xs text-gray-400">거래처마다 이 목록대로 주문하고, 출고확인서를 반영하면 완료 → 주문 내역에 쌓입니다</span>
              <label className="ml-auto flex items-center gap-1.5 text-xs text-gray-500" title="완료 처리할 때 주문 내역에 찍히는 날짜입니다. 이미 완료한 건은 바뀌지 않습니다.">
                주문 날짜
                <input
                  type="date"
                  value={orderDate}
                  onChange={(e) => setOrderDate(e.target.value)}
                  className="px-2 py-1 border border-gray-200 rounded-md text-xs text-gray-900 focus:ring-2 focus:ring-blue-500 outline-none"
                />
              </label>
              <span className="text-sm text-gray-900 font-bold">총 매입원가 {won(jobItems + jobShip)}</span>
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {groups.map((g) => (
                <VendorOrderCard
                  key={g.key}
                  group={g}
                  settlement={settlementOf(g)}
                  autoFee={autoShip(g)}
                  onSaveShip={(fee) => upsertSettlement(g, { shipping_fee: fee })}
                  onComplete={(v, fee) => toggleComplete(g, v, fee ?? shipOf(g))}
                  onMarkAllShipped={() => markAllShipped(g)}
                  onItemStatus={setAllocStatus}
                  busy={completing.has(g.vendor_id ?? g.vendor_label ?? "")}
                  onReconcile={() => setReconcileFor(g)}
                />
              ))}
            </div>
            <div className="mt-3 pt-3 border-t border-gray-200 flex flex-wrap items-center justify-end gap-x-6 gap-y-1 text-sm">
              <span className="text-gray-500">물품비 <b className="text-gray-900">{won(jobItems)}</b></span>
              <span className="text-gray-500">배송비 <b className="text-gray-900">{won(jobShip)}</b></span>
              <span className="text-gray-900 font-bold">합계 {won(jobItems + jobShip)}</span>
            </div>
          </div>
        )}

        <div ref={lineTableRef} className="flex items-center justify-between mt-2 mb-2 scroll-mt-4">
          <h2 className="text-sm font-bold text-gray-900">
            병원 주문 vs 실제 출고
            <span className="ml-2 text-xs font-normal text-gray-400">한 줄을 누르면 거래처/단가가 펼쳐집니다</span>
          </h2>
          <button
            onClick={copyForHospital}
            className="flex items-center gap-1 px-3 py-1.5 border border-gray-200 rounded-lg text-xs text-gray-700 hover:bg-gray-50"
            title="병원에 보낼 변경 내역(거래처·단가 제외) 텍스트를 클립보드에 복사"
          >
            <Copy className="w-3.5 h-3.5" /> 병원용 변경 내역 복사
          </button>
        </div>
        {selectedLines.size > 0 && (
          <div className="flex flex-wrap items-center gap-2 bg-blue-50 border border-blue-200 rounded-xl px-4 py-2.5 mb-2">
            <span className="text-sm font-medium text-blue-800">{selectedLines.size}개 품목 선택됨</span>
            <select
              value={bulkVendor}
              onChange={(e) => setBulkVendor(e.target.value)}
              className="px-2.5 py-1.5 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 outline-none"
            >
              <option value="">거래처 선택</option>
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>{v.name}</option>
              ))}
            </select>
            <button
              onClick={bulkAssignVendor}
              disabled={!bulkVendor}
              className="flex items-center gap-1 px-3 py-1.5 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 disabled:opacity-40"
            >
              <Plus className="w-3.5 h-3.5" /> 선택 품목에 일괄 배정
            </button>
            <button
              onClick={() => setSelectedLines(new Set())}
              className="text-xs text-gray-500 hover:text-gray-800"
            >
              선택 해제
            </button>
            <span className="w-full text-[11px] text-blue-700/80">
              수량은 각 품목의 필요수량, 단가는 거래처 추천가로 채워집니다. 추가 후 개별 수정 가능.
            </span>
          </div>
        )}
        <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-gray-50 border-b border-gray-200 text-[11px] text-gray-500 uppercase">
                <th className="w-8 px-2">
                  <input
                    type="checkbox"
                    aria-label="전체 선택"
                    checked={job.demand_lines.length > 0 && selectedLines.size === job.demand_lines.length}
                    ref={(el) => {
                      if (el) el.indeterminate = selectedLines.size > 0 && selectedLines.size < job.demand_lines.length;
                    }}
                    onChange={(e) =>
                      setSelectedLines(e.target.checked ? new Set(job.demand_lines.map((d) => d.id)) : new Set())
                    }
                    className="align-middle cursor-pointer"
                  />
                </th>
                <th className="w-6"></th>
                <th className="text-left px-3 py-2">주문 제품(병원)</th>
                <th className="text-right px-2 py-2 whitespace-nowrap">주문 수량</th>
                <th className="text-left px-3 py-2">출고 제품(실제)</th>
                <th className="text-right px-2 py-2 whitespace-nowrap">출고 수량</th>
                <th className="text-left px-2 py-2 whitespace-nowrap">거래처</th>
                <th className="text-left px-2 py-2">사유</th>
                <th className="w-10"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {sortedLines.map((d) => {
                const secured = d.sourcing_allocations.reduce((a, x) => a + securedOf(x), 0);
                const ordered = d.sourcing_allocations.reduce((a, x) => a + x.order_qty, 0);
                const reason = reasonOf(d);
                const productLabel = d.product
                  ? `${d.product.name}${d.product.spec ? ` ${d.product.spec}` : ""}`
                  : "(매칭 필요)";
                const showShipped = reason !== "재고 없음";
                const expanded = expandedRows.has(d.id);
                const allocCount = d.sourcing_allocations.length;
                const vendorNames = d.sourcing_allocations
                  .map((a) => a.vendor?.name ?? a.vendor_label ?? "미지정")
                  .join(", ");
                const reasonCls = reason === "재고 없음"
                  ? "bg-red-100 text-red-700"
                  : reason
                  ? "bg-amber-100 text-amber-700"
                  : "";
                return (
                  <Fragment key={d.id}>
                    <tr
                      id={`line-${d.id}`}
                      onClick={() => toggleExpand(d.id)}
                      className={`cursor-pointer hover:bg-blue-50/40 scroll-mt-4 ${
                        pendingIds.has(d.id) ? "bg-amber-50/60" : ""
                      }`}
                    >
                      <td className="px-2 text-center" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label="품목 선택"
                          checked={selectedLines.has(d.id)}
                          onChange={() => toggleSelect(d.id)}
                          className="align-middle cursor-pointer"
                        />
                      </td>
                      <td className="px-2 text-gray-400 text-xs">{expanded ? "▾" : "▸"}</td>
                      <td className="px-3 py-1.5 text-xs text-gray-900 font-medium">{d.raw_name}</td>
                      <td className="px-2 py-1.5 text-right text-xs whitespace-nowrap">
                        {d.required_qty}{d.unit_label ? ` ${d.unit_label}` : ""}
                      </td>
                      <td className="px-3 py-1.5 text-xs text-gray-700">
                        {showShipped ? productLabel : <span className="text-gray-400">—</span>}
                      </td>
                      <td className="px-2 py-1.5 text-right text-xs whitespace-nowrap">
                        {showShipped ? secured : <span className="text-gray-400">—</span>}
                      </td>
                      <td className="px-2 py-1.5 text-xs whitespace-nowrap">
                        {allocCount > 0 ? (
                          <span
                            className="inline-block px-1.5 py-0.5 rounded text-[10px] font-medium bg-gray-100 text-gray-700"
                            title={vendorNames}
                          >
                            {allocCount}곳
                          </span>
                        ) : (
                          <span className="inline-block px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-100 text-amber-700">
                            미배정
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-1.5 text-xs">
                        {reason && (
                          <span className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-medium ${reasonCls}`}>
                            {reason}
                          </span>
                        )}
                      </td>
                      <td className="px-1 text-right">
                        <button
                          onClick={(e) => { e.stopPropagation(); askDeleteDemand(d); }}
                          className="p-2 rounded-md text-gray-400 hover:text-red-600 hover:bg-red-50"
                          title="품목 삭제"
                          aria-label={`${d.raw_name} 품목 삭제`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                    {expanded && (
                      <tr>
                        <td colSpan={9} className="bg-gray-50/70 px-4 py-3">
                          <div className="space-y-3">
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
                              <span className="text-gray-500">발주 {ordered} · 확보 {secured} / 필요 {d.required_qty}</span>
                              <div className="flex items-center gap-1.5">
                                <span className="text-gray-400">납품가(병원가)</span>
                                <input
                                  type="number"
                                  min={0}
                                  defaultValue={d.supply_price ?? ""}
                                  placeholder={d.product?.supply_price != null ? String(d.product.supply_price) : "0"}
                                  onBlur={(e) => updateDemandSupply(d, e.target.value)}
                                  onClick={(e) => e.stopPropagation()}
                                  className="w-24 px-2 py-1 border border-gray-200 rounded-md text-sm text-right focus:ring-2 focus:ring-blue-500 outline-none"
                                />
                                <span className="text-gray-400">원</span>
                                {d.supply_price == null && (
                                  <span className="text-[10px] text-gray-400">
                                    {d.product?.supply_price != null ? "품목마스터 기본값" : "미설정"}
                                  </span>
                                )}
                              </div>
                            </div>
                            <ProductMatch
                              demand={d}
                              onMatch={(pid) => matchProduct(d, pid)}
                              onReprice={() => repriceAllocs(d)}
                            />
                            <TieBreaker
                              options={d.product_id ? vendorOptions[d.product_id] ?? [] : []}
                              allocs={d.sourcing_allocations}
                              onPick={(o) => {
                                const first = d.sourcing_allocations[0];
                                const payload = {
                                  vendor_id: o.vendor_id,
                                  vendor_label: null,
                                  order_qty: first ? first.order_qty : d.required_qty,
                                  unit_price: o.price,
                                };
                                if (first) replaceAlloc(first.id, payload);
                                else addAlloc(d.id, payload);
                              }}
                            />
                            <AllocTable
                              allocs={d.sourcing_allocations}
                              requiredQty={d.required_qty}
                              vendors={vendors}
                              options={d.product_id ? vendorOptions[d.product_id] ?? [] : []}
                              onAdd={(p) => addAlloc(d.id, p)}
                              onReplace={(allocId, p) => replaceAlloc(allocId, p)}
                              onStatus={onStatusChange}
                              onShipped={(a, qty) => updateAlloc(a.id, { shipped_qty: qty })}
                              onDelete={(a) => askDeleteAlloc(d, a)}
                            />
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* 품목 추가 */}
        <div className="bg-white rounded-xl border border-dashed border-gray-300 p-4">
          <p className="text-xs font-medium text-gray-600 mb-2">품목 추가</p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="품목명"
              className="flex-1 min-w-[160px] px-2.5 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 outline-none"
            />
            <input
              value={newQty}
              onChange={(e) => setNewQty(e.target.value)}
              type="number"
              min={0}
              placeholder="수량"
              className="w-20 px-2.5 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 outline-none"
            />
            <input
              value={newUnit}
              onChange={(e) => setNewUnit(e.target.value)}
              placeholder="단위"
              className="w-20 px-2.5 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 outline-none"
            />
            <input
              value={newPurpose}
              onChange={(e) => setNewPurpose(e.target.value)}
              placeholder="용도"
              className="w-32 px-2.5 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 outline-none"
            />
            <button
              onClick={addDemand}
              className="flex items-center gap-1 px-3 py-2 bg-gray-900 text-white rounded-lg text-sm font-medium hover:bg-gray-800"
            >
              <Plus className="w-4 h-4" /> 추가
            </button>
          </div>
        </div>
      </div>

      <ConfirmDialog request={confirmReq} busy={confirmBusy} onCancel={() => setConfirmReq(null)} />

      {reconcileFor && (
        <ReconcileModal
          jobId={id}
          group={reconcileFor}
          demandLines={job.demand_lines.map((d) => ({ id: d.id, raw_name: d.raw_name }))}
          initialFee={shipOf(reconcileFor)}
          onClose={() => setReconcileFor(null)}
          onApply={(rows, fee) => applyReconcile(reconcileFor, rows, fee)}
          busy={completing.has(reconcileFor.vendor_id ?? reconcileFor.vendor_label ?? "")}
        />
      )}
    </>
  );
}

function AllocTable({
  allocs,
  requiredQty,
  vendors,
  options,
  onAdd,
  onReplace,
  onStatus,
  onShipped,
  onDelete,
}: {
  allocs: Alloc[];
  requiredQty: number;
  vendors: Vendor[];
  options: VendorOption[];
  onAdd: (p: { vendor_id: string | null; vendor_label: string | null; order_qty: number; unit_price: number | null }) => void;
  onReplace: (
    allocId: string,
    p: { vendor_id: string | null; vendor_label: string | null; order_qty: number; unit_price: number | null }
  ) => void;
  onStatus: (a: Alloc, status: string) => void;
  onShipped: (a: Alloc, qty: number) => void;
  onDelete: (a: Alloc) => void;
}) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  // null = 새 배정 추가 / 배정 id = 그 배정을 다른 거래처로 교체
  const [editingId, setEditingId] = useState<string | null>(null);
  const [vendorSel, setVendorSel] = useState("");
  const [vendorText, setVendorText] = useState("");
  const [qty, setQty] = useState("");
  const [price, setPrice] = useState("");
  const cheapestId = options.find((o) => o.available)?.vendor_id;
  // 아직 거래처에 안 붙은 남은 필요수량(매번 손으로 안 치게 기본값으로)
  const remaining = Math.max(0, requiredQty - allocs.reduce((s, a) => s + a.order_qty, 0));

  const reset = () => {
    setVendorSel("");
    setVendorText("");
    setQty("");
    setPrice("");
    setEditingId(null);
    setOpen(false);
  };

  const openAdd = () => {
    if (open && editingId === null) return reset();
    setEditingId(null);
    setVendorSel("");
    setVendorText("");
    setQty(String(remaining || requiredQty));
    setPrice("");
    setOpen(true);
  };

  const openReplace = (a: Alloc) => {
    if (open && editingId === a.id) return reset();
    setEditingId(a.id);
    setVendorSel(a.vendor_id ?? (a.vendor_label ? "__new__" : ""));
    setVendorText(a.vendor_label ?? "");
    setQty(String(a.order_qty));
    setPrice(a.unit_price != null ? String(a.unit_price) : "");
    setOpen(true);
  };

  const submit = () => {
    const isNew = vendorSel === "__new__";
    if (!isNew && !vendorSel) return toast.error("거래처를 고르세요.");
    if (isNew && !vendorText.trim()) return toast.error("새 거래처명을 입력하세요.");
    const payload = {
      vendor_id: isNew ? null : vendorSel,
      vendor_label: isNew ? vendorText.trim() : null,
      order_qty: Number(qty) || 0,
      unit_price: price ? Number(price) : null,
    };
    // 같은 품목에 같은 거래처가 두 줄로 겹치는 사고 방지
    const dupe = allocs.find(
      (a) =>
        a.id !== editingId &&
        (payload.vendor_id ? a.vendor_id === payload.vendor_id : a.vendor_id === null && a.vendor_label === payload.vendor_label)
    );
    if (dupe) {
      return toast.error(
        `${dupe.vendor?.name ?? dupe.vendor_label ?? "이 거래처"}는 이미 이 품목에 배정돼 있어요. 그 줄에서 수량을 고치세요.`
      );
    }
    if (editingId) onReplace(editingId, payload);
    else onAdd(payload);
    reset();
  };

  const formOpen = open;
  const editingAlloc = editingId ? allocs.find((a) => a.id === editingId) ?? null : null;

  return (
    <div className="space-y-2">
      {allocs.length > 0 && (
        <div className="space-y-1.5">
          {allocs.map((a) => (
            <div
              key={a.id}
              className={`flex flex-wrap items-center gap-2 text-sm rounded-lg px-3 py-2 ${
                editingId === a.id ? "bg-blue-50 ring-1 ring-blue-200" : "bg-gray-50"
              }`}
            >
              <span className="font-medium text-gray-900 min-w-[100px]">{a.vendor?.name ?? a.vendor_label ?? "미지정"}</span>
              <span className="text-gray-500">발주 {a.order_qty}</span>
              {a.unit_price != null && <span className="text-gray-400">@{a.unit_price.toLocaleString()}</span>}
              <button
                type="button"
                onClick={() => openReplace(a)}
                className="flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-blue-700 border border-blue-200 hover:bg-blue-100"
                title="이 배정의 거래처를 바꿉니다(새로 만들지 않음)"
              >
                <Repeat2 className="w-3.5 h-3.5" /> 바꾸기
              </button>
              <select
                value={a.status}
                onChange={(e) => onStatus(a, e.target.value)}
                className={`ml-auto px-2 py-1 rounded-md text-xs font-medium border-0 outline-none ${STATUS[a.status]?.cls ?? ""}`}
              >
                {Object.entries(STATUS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v.label}
                  </option>
                ))}
              </select>
              {a.status === "partial" && (
                <input
                  key={a.shipped_qty ?? 0}
                  type="number"
                  min={0}
                  max={a.order_qty}
                  defaultValue={a.shipped_qty ?? 0}
                  onFocus={(e) => e.currentTarget.select()}
                  onBlur={(e) => onShipped(a, Number(e.target.value) || 0)}
                  className="w-20 px-2 py-1 border border-amber-300 bg-amber-50 rounded-md text-xs text-right font-medium"
                  title={`실제 받은 수량을 적으세요 (발주 ${a.order_qty})`}
                />
              )}
              <button
                onClick={() => onDelete(a)}
                className="p-2 rounded-md text-gray-400 hover:text-red-600 hover:bg-red-50"
                title="이 배정 삭제"
                aria-label={`${a.vendor?.name ?? a.vendor_label ?? "미지정"} 배정 삭제`}
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      )}

      <button
        type="button"
        onClick={openAdd}
        className="flex items-center gap-1 text-xs font-medium text-gray-500 hover:text-gray-800"
      >
        {allocs.length > 0 ? "+ 거래처 추가" : "거래처 고르기"}
        {formOpen && editingId === null ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
      </button>

      {formOpen && (
        <>
          {editingAlloc && (
            <p className="text-xs text-blue-700 bg-blue-50 border border-blue-200 rounded-md px-2 py-1.5">
              <b>{editingAlloc.vendor?.name ?? editingAlloc.vendor_label ?? "미지정"}</b> 배정을 다른 거래처로 바꿉니다. 줄이 늘지 않습니다.
            </p>
          )}
          {options.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <span className="text-xs text-gray-400">추천:</span>
          {options.map((o) => (
            <button
              key={o.vendor_id}
              disabled={!o.available}
              onClick={() => {
                setVendorSel(o.vendor_id);
                setPrice(o.price != null ? String(o.price) : "");
                if (!qty) setQty(String(remaining || requiredQty));
              }}
              title={o.available ? "클릭하면 단가·수량 자동입력" : "품절/중단"}
              className={`px-2 py-1 rounded-md text-xs border transition ${
                !o.available
                  ? "border-gray-200 text-gray-300 line-through cursor-not-allowed"
                  : o.vendor_id === cheapestId
                  ? "border-emerald-300 bg-emerald-50 text-emerald-700 font-medium hover:bg-emerald-100"
                  : "border-blue-200 text-blue-700 hover:bg-blue-50"
              }`}
            >
              {o.vendor_id === cheapestId && o.available ? "최저 " : ""}
              {o.vendor_name} {o.price != null ? o.price.toLocaleString() : "-"}
              {!o.available ? " ⛔" : ""}
            </button>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <select
          value={vendorSel}
          onChange={(e) => setVendorSel(e.target.value)}
          className="px-2.5 py-1.5 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 outline-none"
        >
          <option value="">거래처 선택</option>
          {vendors.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
            </option>
          ))}
          <option value="__new__">+ 새 거래처 직접 입력</option>
        </select>
        {vendorSel === "__new__" && (
          <input
            value={vendorText}
            onChange={(e) => setVendorText(e.target.value)}
            placeholder="새 거래처명"
            className="w-32 px-2.5 py-1.5 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 outline-none"
          />
        )}
        <input
          value={qty}
          onChange={(e) => setQty(e.target.value)}
          type="number"
          min={0}
          placeholder="발주수량"
          className="w-24 px-2.5 py-1.5 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 outline-none"
        />
        <input
          value={price}
          onChange={(e) => setPrice(e.target.value)}
          type="number"
          min={0}
          placeholder="단가"
          className="w-24 px-2.5 py-1.5 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 outline-none"
        />
        <button
          onClick={submit}
          className={`flex items-center gap-1 px-3 py-1.5 text-white rounded-lg text-sm font-medium ${
            editingId ? "bg-amber-600 hover:bg-amber-700" : "bg-blue-600 hover:bg-blue-700"
          }`}
        >
          {editingId ? (
            <>
              <Repeat2 className="w-3.5 h-3.5" /> 이 거래처로 바꾸기
            </>
          ) : (
            <>
              <Plus className="w-3.5 h-3.5" /> 거래처 추가
            </>
          )}
        </button>
        <button
          type="button"
          onClick={reset}
          className="px-3 py-1.5 text-sm text-gray-600 hover:bg-gray-100 rounded-lg"
        >
          취소
        </button>
      </div>
        </>
      )}
    </div>
  );
}

function VendorOrderCard({
  group,
  settlement,
  autoFee,
  onSaveShip,
  onComplete,
  onMarkAllShipped,
  onItemStatus,
  busy,
  onReconcile,
}: {
  group: VendorGroup;
  settlement: Settlement | undefined;
  autoFee: number;
  onSaveShip: (fee: number) => void;
  onComplete: (v: boolean, fee?: number) => void;
  onMarkAllShipped: () => void;
  onItemStatus: (allocId: string, status: string) => void;
  busy: boolean;
  onReconcile: () => void;
}) {
  const toast = useToast();
  const effectiveFee = settlement ? settlement.shipping_fee : autoFee;
  const [fee, setFee] = useState(String(effectiveFee));
  useEffect(() => {
    setFee(String(effectiveFee));
  }, [effectiveFee]);
  const isLater = group.policy === "later";
  const done = settlement?.settled ?? false;
  const orderItems = group.items.filter((it) => it.qty > 0);
  const total = group.subtotal + (Number(fee) || 0);
  const commit = () => {
    const v = Number(fee) || 0;
    if (v !== effectiveFee) onSaveShip(v);
  };
  const copyOrder = async () => {
    const text = orderItems.map((it) => `${it.name} ${it.qty}${it.unit ?? ""}`).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${group.name} 주문 ${orderItems.length}건 복사됨`);
    } catch {
      toast.error("복사 실패 — 직접 선택해 복사하세요.");
    }
  };
  return (
    <div className={`rounded-lg border ${done ? "border-emerald-200 bg-emerald-50/40" : "border-gray-200"}`}>
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-gray-100">
        <span className="font-bold text-gray-900">{group.name}</span>
        <span
          className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
            isLater ? "bg-amber-100 text-amber-700" : "bg-blue-100 text-blue-700"
          }`}
          title={isLater ? "후책정: 주문량 보고 거래처가 배송비를 책정 → 직접 입력" : "규칙형: 무료기준 이상이면 0, 아니면 정액 자동"}
        >
          {isLater ? "후책정" : "자동"}
        </span>
        <span className="text-xs text-gray-400">
          확정 {orderItems.filter((it) => it.status !== "ordered").length}/{orderItems.length}품목
        </span>
        {done && (
          <span className="inline-flex items-center gap-0.5 text-[10px] text-emerald-700 font-medium">
            <CheckCircle2 className="w-3 h-3" /> 완료
          </span>
        )}
        <button
          onClick={copyOrder}
          className="ml-auto flex items-center gap-1 px-2 py-1 border border-gray-200 rounded-md text-xs text-gray-700 hover:bg-gray-50"
          title="이 거래처 주문 목록을 복사 — 사이트·카톡에 붙여넣기"
        >
          <Copy className="w-3.5 h-3.5" /> 복사
        </button>
      </div>

      <table className="w-full text-sm">
        <tbody>
          {orderItems.map((it, i) => (
            <tr key={i} className="border-b border-gray-50 last:border-0">
              <td className="pl-3 pr-1 py-1.5 w-6">
                {it.status === "partial" ? (
                  <span
                    className="text-[10px] font-medium text-amber-700"
                    title={`부분출고 ${it.qty}/${it.orderQty} — 수량은 아래 품목표에서 고칩니다`}
                  >
                    부분
                  </span>
                ) : (
                  <input
                    type="checkbox"
                    checked={it.status === "shipped"}
                    disabled={done}
                    onChange={(e) => onItemStatus(it.allocId, e.target.checked ? "shipped" : "ordered")}
                    className="align-middle cursor-pointer disabled:cursor-not-allowed"
                    title={
                      done
                        ? "완료된 거래처입니다. 바꾸려면 먼저 완료를 취소하세요"
                        : it.status === "shipped"
                        ? "출고완료 — 누르면 '주문'으로 되돌립니다"
                        : "출고완료로 표시 — 완료하면 주문 내역에 올라갑니다"
                    }
                    aria-label={`${it.name} 출고완료`}
                  />
                )}
              </td>
              <td className={`px-1 py-1.5 ${it.status === "ordered" ? "text-gray-400" : "text-gray-900"}`}>{it.name}</td>
              <td className="px-2 py-1.5 text-right text-gray-700 whitespace-nowrap">
                {it.qty}
                {it.unit ?? ""}
              </td>
              <td className="px-2 py-1.5 text-right text-gray-400 whitespace-nowrap">
                {it.price != null ? `@${it.price.toLocaleString()}` : "-"}
              </td>
              <td className="px-3 py-1.5 text-right text-gray-700 whitespace-nowrap">
                {it.price != null ? won(it.qty * it.price) : "-"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 border-t border-gray-100 text-sm">
        <span className="text-gray-500">물품 {won(group.subtotal)}</span>
        <div className="flex items-center gap-1">
          <span className="text-xs text-gray-400">배송비</span>
          <input
            type="number"
            min={0}
            value={fee}
            onChange={(e) => setFee(e.target.value)}
            onBlur={commit}
            className="w-20 px-2 py-1 border border-gray-200 rounded-md text-sm text-right"
          />
          {!isLater && !settlement && autoFee === 0 && group.freeMin > 0 && (
            <span className="text-[10px] text-emerald-600">무료</span>
          )}
        </div>
        <span className="font-bold text-gray-900">합계 {won(total)}</span>
        <div className="ml-auto flex items-center gap-2">
          <button
            onClick={onReconcile}
            className="flex items-center gap-1 px-2 py-1 border border-gray-200 rounded-md text-xs text-gray-700 hover:bg-gray-50"
            title="출고확인서/명세서를 올려 실제 출고수량·단가·배송비를 반영 → 완료 처리"
          >
            <Upload className="w-3.5 h-3.5" /> 출고확인서
          </button>
          {!done && (
            <button
              onClick={onMarkAllShipped}
              className="flex items-center gap-1 px-2 py-1 border border-gray-200 rounded-md text-xs text-gray-700 hover:bg-gray-50"
              title="'주문' 상태인 품목을 한 번에 '출고완료'로 바꿉니다. 부분출고·출고불가는 그대로 둡니다"
            >
              <CheckCircle2 className="w-3.5 h-3.5" /> 전부 출고완료
            </button>
          )}
          {done ? (
            <button
              onClick={() => onComplete(false)}
              disabled={busy}
              className="flex items-center gap-1 px-2 py-1 border border-gray-200 rounded-md text-xs text-gray-500 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
              title="완료를 취소하고 주문 내역에서 내립니다"
            >
              {busy ? "처리 중…" : "완료 취소"}
            </button>
          ) : (
            <button
              onClick={() => onComplete(true, Number(fee) || 0)}
              disabled={busy}
              className="flex items-center gap-1 px-3 py-1 rounded-md text-xs font-medium bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed"
              title="이 거래처 발주를 완료하고 주문 내역에 올립니다"
            >
              <CheckCircle2 className="w-3.5 h-3.5" /> {busy ? "처리 중…" : "완료"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function ReconcileModal({
  jobId,
  group,
  demandLines,
  initialFee,
  onClose,
  onApply,
  busy,
}: {
  jobId: string;
  group: VendorGroup;
  demandLines: { id: string; raw_name: string }[];
  initialFee: number;
  onClose: () => void;
  onApply: (rows: ReconcileRow[], fee: number) => void;
  busy?: boolean;
}) {
  const toast = useToast();
  const [text, setText] = useState("");
  const [file, setFile] = useState<{ base64: string; mime: string; name: string } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [rows, setRows] = useState<ReconcileRow[] | null>(null);
  const [fee, setFee] = useState(initialFee);

  const onPickFile = (f: File | undefined | null) => {
    if (!f) return;
    const isImage = f.type.startsWith("image/");
    const isPdf = f.type === "application/pdf";
    if (!isImage && !isPdf) return toast.error("이미지 또는 PDF 파일만 올릴 수 있어요.");
    if (f.size > 15 * 1024 * 1024) return toast.error("파일이 너무 커요. 15MB 이하로 올려주세요.");
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result);
      setFile({
        base64: res.split(",")[1] ?? "",
        mime: f.type || (isPdf ? "application/pdf" : "image/png"),
        name: f.name || "파일",
      });
    };
    reader.readAsDataURL(f);
  };
  const handlePaste = (e: React.ClipboardEvent) => {
    for (const it of Array.from(e.clipboardData?.items ?? [])) {
      if (it.type.startsWith("image/") || it.type === "application/pdf") {
        onPickFile(it.getAsFile());
        e.preventDefault();
        return;
      }
    }
  };

  const analyze = async () => {
    if (!text.trim() && !file) return toast.error("출고확인서 텍스트·이미지·PDF 중 하나를 넣어주세요.");
    setAnalyzing(true);
    try {
      const res = await fetch("/api/reconcile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jobId,
          text: text.trim() || undefined,
          imageBase64: file?.base64,
          imageMimeType: file?.mime,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) throw new Error(data?.error || "분석에 실패했어요. 잠시 후 다시 시도해 주세요.");
      const items = (data.items as ReconcileRow[]) || [];
      setRows(items);
      if (typeof data.shipping_fee === "number" && data.shipping_fee > 0) setFee(data.shipping_fee);
      if (items.length === 0) toast.info("추출된 품목이 없습니다.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "분석 오류");
    } finally {
      setAnalyzing(false);
    }
  };

  const setRow = (i: number, patch: Partial<ReconcileRow>) =>
    setRows((prev) => (prev ? prev.map((r, j) => (j === i ? { ...r, ...patch } : r)) : prev));

  const itemsTotal = (rows ?? []).reduce((s, r) => s + (Number(r.qty) || 0) * (r.unit_price ?? 0), 0);
  const matchedCount = (rows ?? []).filter((r) => r.demand_line_id).length;

  return (
    <div
      className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50"
      onDragOver={(e) => {
        e.preventDefault();
        if (!rows) setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.target === e.currentTarget) setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        if (!rows) onPickFile(e.dataTransfer.files?.[0]);
      }}
    >
      <div className="bg-white rounded-xl shadow-lg max-w-2xl w-full max-h-[90vh] overflow-y-auto">
        <div className="sticky top-0 bg-white border-b border-gray-200 px-5 py-3 flex justify-between items-center">
          <h2 className="text-base font-bold text-gray-900">{group.name} · 출고확인서 반영</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-700">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-5 space-y-4">
          {!rows && (
            <div
              className={`space-y-4 rounded-lg transition ${
                dragOver ? "ring-2 ring-blue-400 ring-offset-2" : ""
              }`}
            >
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                onPaste={handlePaste}
                rows={5}
                placeholder="거래처 출고확인서/거래명세서 텍스트를 붙여넣거나, 이미지·PDF 파일을 여기로 끌어다 놓으세요(Ctrl+V도 가능)."
                className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 outline-none resize-y"
              />
              {dragOver && (
                <div className="text-xs text-blue-700 bg-blue-50 border border-dashed border-blue-300 rounded-lg px-3 py-2 text-center">
                  여기에 놓으면 파일이 첨부됩니다
                </div>
              )}
              {file && (
                <div className="flex items-center gap-2 text-xs text-emerald-700 bg-emerald-50 rounded-lg px-3 py-2">
                  <span className="flex-1 truncate">첨부됨: {file.name}</span>
                  <button onClick={() => setFile(null)} className="text-emerald-700 hover:text-emerald-900">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
              <div className="flex items-center gap-2">
                <label className="flex items-center gap-1.5 px-3 py-2 border border-gray-200 rounded-lg text-sm cursor-pointer hover:bg-gray-50">
                  <Upload className="w-4 h-4" /> 파일 선택
                  <input
                    type="file"
                    accept="image/*,application/pdf"
                    className="hidden"
                    onChange={(e) => onPickFile(e.target.files?.[0])}
                  />
                </label>
                <button
                  onClick={analyze}
                  disabled={analyzing}
                  className="ml-auto flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 disabled:opacity-50"
                >
                  <Sparkles className="w-4 h-4" /> {analyzing ? "분석 중..." : "AI 분석"}
                </button>
              </div>
            </div>
          )}

          {rows && (
            <>
              <p className="text-xs text-gray-500">
                추출 {rows.length}건 · 자동매칭 {matchedCount}건
                {rows.length - matchedCount > 0 ? (
                  <span className="text-amber-600 font-medium"> · 확인 필요 {rows.length - matchedCount}건(주황칸)</span>
                ) : (
                  <span className="text-emerald-600 font-medium"> · 모두 매칭됨</span>
                )}
                {" "}— 수량·단가를 확인하고 반영하세요.
              </p>
              <div className="space-y-2">
                {rows.map((r, i) => (
                  <div key={i} className="flex flex-wrap items-center gap-2 text-sm border-b border-gray-100 pb-2 last:border-0">
                    <select
                      value={r.demand_line_id ?? ""}
                      onChange={(e) => setRow(i, { demand_line_id: e.target.value || null })}
                      className={`flex-1 min-w-[170px] px-2 py-1.5 border rounded-lg text-sm ${
                        r.demand_line_id ? "border-gray-200" : "border-amber-300 bg-amber-50"
                      }`}
                    >
                      <option value="">매칭 안 함 (무시)</option>
                      {demandLines.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.raw_name}
                        </option>
                      ))}
                    </select>
                    <span className="text-xs text-gray-400 min-w-[70px] max-w-[120px] truncate" title={r.doc_name}>
                      {r.doc_name}
                    </span>
                    <input
                      type="number"
                      min={0}
                      value={r.qty}
                      onChange={(e) => setRow(i, { qty: Number(e.target.value) })}
                      title="출고수량"
                      className="w-16 px-2 py-1.5 border border-gray-200 rounded-lg text-sm text-right"
                    />
                    <input
                      type="number"
                      min={0}
                      value={r.unit_price ?? ""}
                      onChange={(e) => setRow(i, { unit_price: e.target.value === "" ? null : Number(e.target.value) })}
                      placeholder="단가"
                      className="w-24 px-2 py-1.5 border border-gray-200 rounded-lg text-sm text-right"
                    />
                    <button
                      onClick={() => setRows((prev) => prev?.filter((_, j) => j !== i) ?? prev)}
                      className="p-2 rounded-md text-gray-400 hover:text-red-600 hover:bg-red-50"
                      title="이 줄 빼기"
                      aria-label="이 줄 빼기"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
              <div className="flex items-center gap-2 text-sm pt-1">
                <span className="text-gray-500">배송비</span>
                <input
                  type="number"
                  min={0}
                  value={fee}
                  onChange={(e) => setFee(Number(e.target.value) || 0)}
                  className="w-28 px-2 py-1.5 border border-gray-200 rounded-lg text-sm text-right"
                />
                <span className="ml-auto text-gray-500">
                  물품 {won(itemsTotal)} · 합계 <b className="text-gray-900">{won(itemsTotal + fee)}</b>
                </span>
              </div>
            </>
          )}
        </div>
        <div className="sticky bottom-0 bg-white border-t border-gray-200 px-5 py-3 flex gap-2 justify-end">
          <button onClick={onClose} className="px-4 py-2 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50">
            취소
          </button>
          {rows && (
            <button
              onClick={() => onApply(rows, fee)}
              disabled={busy}
              className="px-4 py-2 bg-gray-900 text-white rounded-lg text-sm font-medium hover:bg-gray-800 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {busy ? "반영 중…" : "반영"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
