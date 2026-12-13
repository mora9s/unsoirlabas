import { DecisionForm, FlightCard, TransferSheet } from "./FamilyLogistics";
import FieldDay from "./FieldDay";
import type { PlanDay } from "../family-programme";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { daily, photoLabels, credits } from "../family-programme";
import { kindLabels, places, stages, tasks } from "../family-data";
import type { Kind, Place, StageId } from "../family-data";
import {
  dateLabel,
  downloadFile,
  emptyChoice,
  exportFamily,
  exportReading,
  familyKey,
  money,
  parseFamilyExport,
  readFamily,
  safeUrl,
  saveFamily,
  statusLabels,
  totals,
} from "../family-store";
import type { Choice, Expense, FamilyState } from "../family-store";
import OfflineAccess from "./OfflineAccess";
import { createId } from "../id";
import { readUpcoming } from "../upcoming-trips";
import type { UpcomingTrip } from "../upcoming-trips";
import { isLegacyConsultation } from "../legacy-consultation";
import { readJournals, saveUpcomingMetadataUnlocked } from "../trip-journals";

import { withMediaDurabilityLock } from "../durability-lock";
import "./family-planner.css";
const FamilyMap = lazy(() => import("./FamilyMap"));
type Tab = "explore" | "days" | "budget" | "prepare";
type FamilyAuthority = {
  data: FamilyState;
  read: () => Promise<FamilyState>;
  update: (operation: (data: FamilyState) => FamilyState) => Promise<void>;
  ensureTrip: (trip: UpcomingTrip) => Promise<void>;
};
function DayNote({
  date,
  saved,
  onSave,
}: {
  date: string;
  saved: string;
  onSave: (value: string, original: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState(saved);
  const original = useRef(saved);
  const dirty = useRef(false);
  const saving = useRef(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!dirty.current) {
      setDraft(saved);
      original.current = saved;
    }
  }, [saved]);
  return (
    <label className="fp-day-note">
      Nos notes pour le {dateLabel(date)}
      <textarea
        value={draft}
        readOnly={pending}
        rows={2}
        maxLength={3000}
        placeholder="Un horaire, un rendez-vous, une envie…"
        onChange={(e) => {
          setDraft(e.target.value);
          dirty.current = true;
          setMessage("");
        }}
        onBlur={async () => {
          if (dirty.current && draft !== original.current && !saving.current) {
            saving.current = true;
            setPending(true);
            setMessage("");
            if (await onSave(draft, original.current)) {
              dirty.current = false;
              original.current = draft;
              setMessage("Notes enregistrées.");
            } else
              setMessage(
                "Notes non enregistrées : conservez ce texte et vérifiez le message ci-dessus.",
              );
            saving.current = false;
            setPending(false);
          }
        }}
      />
      {message && <small role="status">{message}</small>}
    </label>
  );
}
function Modal({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    d?.showModal();
    return () => {
      d?.close();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="fp-dialog"
      aria-labelledby="fp-dialog-title"
      onCancel={(e) => { e.preventDefault(); close(); }}
    >
      <header>
        <p className="eyebrow">Votre préparation</p>
        <button
          type="button"
          className="fp-close"
          onClick={close}
          aria-label="Fermer la fiche"
        >
          ×
        </button>
        <h2 id="fp-dialog-title">{title}</h2>
      </header>
      {children}
    </dialog>
  );
}
function ChoiceEditor({
  place,
  choice,
  onSave,
  close,
  editPlace,
  removePlace,
}: {
  place: Place;
  choice: Choice;
  onSave: (choice: Choice, original: Choice) => Promise<boolean>;
  close: () => void;
  editPlace?: () => void;
  removePlace?: () => void;
}) {
  const [draft, setDraft] = useState(choice),
    [error, setError] = useState("");
  const [original] = useState(choice);
  const saving = useRef(false);
  const stage = stages.find((s) => s.id === place.stage)!;
  const patch = (v: Partial<Choice>) => setDraft((c) => ({ ...c, ...v }));
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving.current) return;
    if (
      draft.date &&
      draft.date !== original.date &&
      (draft.date < stage.start || draft.date > stage.end)
    ) {
      setError("Choisissez une date pendant cette étape.");
      return;
    }
    if (Number(draft.paid) > Number(draft.cost)) {
      setError("Le montant payé ne peut pas dépasser le total renseigné.");
      return;
    }
    if (
      Number(draft.paid) > 0 &&
      !["chosen", "booked"].includes(draft.status)
    ) {
      setError(
        "Une option avec un paiement doit être retenue ou réservée pour figurer dans le budget.",
      );
      return;
    }
    saving.current = true;
    setBusy(true);
    const ok = await onSave(draft, original);
    setBusy(false);
    saving.current = false;
    if (ok) close();
    else
      setError(
        "Enregistrement impossible. Consultez le message de stockage et exportez votre copie si nécessaire.",
      );
  }
  return (
    <Modal title={place.name} close={() => { if (!saving.current) close(); }}>
      <fieldset disabled={busy} className="fp-write-fields">
      <div className="fp-detail-intro">
        <span className={`fp-kind ${place.kind}`}>
          {kindLabels[place.kind]}
        </span>
        <span>
          {stage.name} · {place.duration}
        </span>
      </div>
      <p>{place.description}</p>
      {editPlace && (
        <div className="fp-source-links">
          <button type="button" className="fp-inline" onClick={editPlace}>
            Modifier mon lieu
          </button>
          <button type="button" className="fp-inline" onClick={removePlace}>
            Supprimer mon lieu
          </button>
        </div>
      )}
      <div className="fp-advice">
        <strong>Avec les enfants</strong>
        <p>{place.family}</p>
        <strong>Avant de choisir</strong>
        <p>{place.caution}</p>
      </div>
      {place.price && <p className="fp-price-note">{place.price}</p>}
      <div className="fp-source-links">
        {place.source && safeUrl(place.source) && (
          <a href={place.source} target="_blank" rel="noreferrer">
            Site / source ↗
          </a>
        )}
        <a
          href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${place.name} ${stage.name} Philippines`)}`}
          target="_blank"
          rel="noreferrer"
        >
          Chercher l’adresse ↗
        </a>
      </div>
      <p className="fp-fine">
        {place.verified
          ? "Source consultée le 5 novembre 2026."
          : "Piste à vérifier auprès de l’établissement ou de l’office local."}{" "}
        Prix, horaires et disponibilités 2027 non confirmés. Position
        indicative.
      </p>
      <form onSubmit={submit} className="fp-edit-form">
        <div className="fp-form-grid">
          <label>
            Notre décision
            <select
              value={draft.status}
              onChange={(e) =>
                patch({ status: e.target.value as Choice["status"] })
              }
            >
              {Object.entries(statusLabels).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          <label>
            {place.kind === "hotel"
              ? "Date d’arrivée envisagée"
              : "Ajouter à une journée"}
            <input
              type="date"
              min={
                draft.date &&
                draft.date === original.date &&
                draft.date < stage.start
                  ? draft.date
                  : stage.start
              }
              max={
                draft.date === original.date && draft.date > stage.end
                  ? draft.date
                  : stage.end
              }
              value={draft.date}
              onChange={(e) =>
                patch({
                  date: e.target.value,
                  ...(e.target.value && draft.status === "idea"
                    ? { status: "chosen" as const }
                    : {}),
                })
              }
            />
          </label>
        </div>
        <p className="fp-fine">
          {draft.date &&
            (draft.date < stage.start || draft.date > stage.end) && (
              <strong>
                Date de l’ancien circuit conservée. Vérifiez-la avant de
                modifier votre choix.{" "}
              </strong>
            )}
          « Réservé » est votre déclaration : l’application ne réserve rien. Une
          date associe cette option à votre programme.
        </p>
        <label>
          Nos notes
          <textarea
            value={draft.notes}
            maxLength={4000}
            rows={3}
            placeholder="Ce qui nous plaît, questions à poser, alternative en cas de pluie…"
            onChange={(e) => patch({ notes: e.target.value })}
          />
        </label>
        {place.kind === "hotel" && (
          <details className="fp-cost-details">
            <summary>Chambre et conditions du devis</summary>
            <label>
              Couchages exacts pour quatre
              <input
                maxLength={500}
                value={draft.room ?? ""}
                onChange={(e) => patch({ room: e.target.value })}
              />
            </label>
            <label>
              Petit-déjeuner, piscine, arrivée et services inclus
              <input
                maxLength={500}
                value={draft.included ?? ""}
                onChange={(e) => patch({ included: e.target.value })}
              />
            </label>
            <label>
              Annulation gratuite jusqu’au
              <input
                type="date"
                value={draft.cancelBy ?? ""}
                onChange={(e) => patch({ cancelBy: e.target.value })}
              />
            </label>
          </details>
        )}
        <details className="fp-cost-details">
          <summary>Prix, paiement et réservation</summary>
          <div className="fp-form-grid">
            <label>
              {place.kind === "hotel"
                ? `Total du séjour · ${stage.nights} nuits · 4 personnes (€)`
                : "Montant total pour quatre (€)"}
              <input
                type="number"
                min="0"
                max="1000000"
                step="0.01"
                value={draft.cost}
                onChange={(e) => patch({ cost: e.target.value })}
              />
            </label>
            <label>
              Déjà payé pour quatre (€)
              <input
                type="number"
                min="0"
                max="1000000"
                step="0.01"
                value={draft.paid}
                onChange={(e) => patch({ paid: e.target.value })}
              />
            </label>
            <label>
              Nature du prix
              <select
                value={draft.priceType}
                onChange={(e) =>
                  patch({ priceType: e.target.value as Choice["priceType"] })
                }
              >
                <option value="estimate">Estimation personnelle</option>
                <option value="quote">Devis reçu</option>
                <option value="confirmed">Prix confirmé par vous</option>
              </select>
            </label>
            <label>
              Date de vérification du prix
              <input
                type="date"
                value={draft.checked}
                onChange={(e) => patch({ checked: e.target.value })}
              />
            </label>
          </div>
          <label>
            Référence / conditions d’annulation
            <input
              maxLength={300}
              value={draft.reference}
              onChange={(e) => patch({ reference: e.target.value })}
            />
          </label>
        </details>
        {error && (
          <p role="alert" className="fp-error">
            {error}
          </p>
        )}
        <div className="fp-dialog-actions">
          <button className="fp-primary" type="submit">
            Enregistrer mon choix
          </button>
          <button className="fp-secondary" type="button" onClick={close}>
            Annuler
          </button>
        </div>
      </form>
      </fieldset>
    </Modal>
  );
}
function AddPlace({
  stage,
  onAdd,
  close,
  initial,
}: {
  stage: StageId;
  onAdd: (place: Place) => Promise<boolean>;
  close: () => void;
  initial?: Place;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (saving.current) return;
    const d = new FormData(e.currentTarget),
      s = stages.find((s) => s.id === d.get("stage"))!;
    const source = String(d.get("source") || "").trim();
    if (source && !safeUrl(source)) {
      setError("Utilisez un lien HTTPS complet.");
      return;
    }
    const lat = d.get("lat"),
      lon = d.get("lon");
    if (Boolean(lat) !== Boolean(lon)) {
      setError(
        "Renseignez latitude et longitude ensemble, ou laissez les deux vides.",
      );
      return;
    }
    const p: Place = {
      id: initial?.id ?? `custom-${createId()}`,
      stage: s.id,
      kind: d.get("kind") as Kind,
      name: String(d.get("name")).trim(),
      description: String(d.get("description")).trim(),
      family: "À vérifier selon nos besoins.",
      caution: lat
        ? "Position saisie par vous, à vérifier."
        : "Repère placé au centre de l’étape ; adresse exacte à vérifier.",
      lat: lat ? Number(lat) : s.lat,
      lon: lon ? Number(lon) : s.lon,
      source,
      verified: false,
      tags: ["Ajout personnel"],
      duration: "À préciser",
    };
    saving.current = true;
    setBusy(true);
    const ok = await onAdd(p);
    setBusy(false);
    saving.current = false;
    if (ok) close();
    else
      setError(
        "Impossible d’ajouter ce lieu. Vérifiez les données et le stockage.",
      );
  }
  return (
    <Modal
      title={initial ? "Modifier mon idée" : "Une nouvelle idée"}
      close={() => { if (!saving.current) close(); }}
    >
      <fieldset disabled={busy} className="fp-write-fields">
      <form onSubmit={submit} className="fp-edit-form">
        <label>
          Nom du lieu
          <input
            name="name"
            required
            maxLength={160}
            defaultValue={initial?.name}
          />
        </label>
        <div className="fp-form-grid">
          <label>
            Étape
            <select name="stage" defaultValue={stage}>
              {stages.map((s) => (
                <option value={s.id} key={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Catégorie
            <select name="kind" defaultValue={initial?.kind ?? "hotel"}>
              {Object.entries(kindLabels).map(([v, l]) => (
                <option value={v} key={v}>
                  {l}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label>
          Ce qui nous attire
          <textarea
            name="description"
            maxLength={2000}
            rows={3}
            defaultValue={initial?.description}
          />
        </label>
        <label>
          Lien de l’établissement
          <input
            name="source"
            defaultValue={initial?.source}
            type="url"
            placeholder="https://…"
            maxLength={1000}
          />
        </label>
        <details>
          <summary>Situer précisément sur la carte</summary>
          <p className="fp-fine">
            Facultatif. Sans coordonnées, le repère reste au centre de l’étape.
          </p>
          <div className="fp-form-grid">
            <label>
              Latitude
              <input
                name="lat"
                type="number"
                min="-90"
                max="90"
                step="any"
                defaultValue={initial?.lat}
              />
            </label>
            <label>
              Longitude
              <input
                name="lon"
                type="number"
                min="-180"
                max="180"
                step="any"
                defaultValue={initial?.lon}
              />
            </label>
          </div>
        </details>
        {error && (
          <p role="alert" className="fp-error">
            {error}
          </p>
        )}
        <button className="fp-primary" type="submit">
          {initial ? "Enregistrer mon lieu" : "Ajouter mon idée"}
        </button>
      </form>
      </fieldset>
    </Modal>
  );
}
const familyTripId = "family-philippines-2027";
function hasFamilyJournal() {
  return readUpcoming().trips.some(trip => trip.id === familyTripId) ||
    readJournals().data.journals.some(journal => journal.tripId === familyTripId);
}

export default function FamilyPlanner({ authority }: { authority?: FamilyAuthority }) {
  const [legacy, setStored] = useState(() => authority ? undefined : readFamily()),
    [stage, setStage] = useState<StageId | "all">("all"),
    [tab, setTab] = useState<Tab>("days");
  const [kind, setKind] = useState<Kind | "all">("all"),
    [query, setQuery] = useState(""),
    [savedOnly, setSavedOnly] = useState(false),
    [relaxed, setRelaxed] = useState(false);
  const [layout, setLayout] = useState<"both" | "list" | "map">("both"),
    [selected, setSelected] = useState<string | null>(null),
    [adding, setAdding] = useState(false),
    [compare, setCompare] = useState<string[]>([]),
    [comparing, setComparing] = useState(false);
  const [notice, setNotice] = useState(""),
    [staged, setStaged] = useState<FamilyState | null>(null),
    [importConfirmed, setImportConfirmed] = useState(false);
  const [editingPlace, setEditingPlace] = useState<Place | undefined>();
  const [fieldDay, setFieldDay] = useState<PlanDay | null>(null);
  const [budgetOpening, setBudgetOpening] = useState<number>();
  const [budgetPending, setBudgetPending] = useState(false);
  const budgetSaving = useRef(false);
  const [expenseDrafts, setExpenseDrafts] = useState<Record<string, Expense>>({});
  const [pendingExpenses, setPendingExpenses] = useState<string[]>([]);
  const expenseSaves = useRef(new Set<string>());
  const manilaToday = new Intl.DateTimeFormat("sv-SE", {timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit"}).format(new Date());
  const todayPlan = daily.find(d => d.date === manilaToday);
  const stored = authority ? { data: authority.data, error: "" } : legacy!;
  const data = stored.data,
    all = useMemo(() => [...places, ...data.custom], [data.custom]),
    current = stages.find((s) => s.id === stage),
    sums = totals(data);
  const file = useRef<HTMLInputElement>(null);
  const expenseRows = [
    ...data.expenses.map(row => Object.hasOwn(expenseDrafts, row.id) ? expenseDrafts[row.id] : row),
    ...Object.values(expenseDrafts).filter(row => !data.expenses.some(saved => saved.id === row.id)),
  ];
  function clearExpenseDraft(id: string) {
    setExpenseDrafts(drafts => {
      const next = { ...drafts };
      delete next[id];
      return next;
    });
  }
  const backupSnapshot = useRef<string | null | undefined>(undefined);
  const isTransactional = Boolean(authority);
  const consultation = !isTransactional && isLegacyConsultation();
  const [canReadJournal, setCanReadJournal] = useState(() => consultation && hasFamilyJournal());
  useEffect(() => {
    const refresh = () => {
      setStored(readFamily());
      if (consultation) setCanReadJournal(hasFamilyJournal());
    };
    const showMap = () => {
      setTab("explore");
      setLayout("map");
      document
        .getElementById("family-content")
        ?.scrollIntoView({ behavior: "instant" });
    };
    window.addEventListener("family-show-map", showMap);
    if (!isTransactional) {
      window.addEventListener("storage", refresh);
      window.addEventListener("family-planner-updated", refresh);
    }
    return () => {
      window.removeEventListener("family-show-map", showMap);
      window.removeEventListener("storage", refresh);
      window.removeEventListener("family-planner-updated", refresh);
    };
  }, [isTransactional, consultation]);
  async function openJournal() {
    try {
      const id = familyTripId;
      if (consultation) {
        if (hasFamilyJournal()) window.location.hash = `trip/${id}`;
        else setCanReadJournal(false);
        return;
      }
      const trip: UpcomingTrip = {
        id,
        destination: "Philippines · notre voyage",
        departure: stages[0].start,
        endDate: stages[stages.length - 1].end,
        plan: {
          ideas: [],
          notes: "Voyage familial envisagé, aucune réservation confirmée automatiquement. Préparation détaillée, alternatives et budget dans Philippines 2027 (#philippines).",
          stops: stages.map((s) => ({
            id: `base-${s.id}`,
            place: s.name,
            date: s.start,
            point: { lat: s.lat, lon: s.lon },
            kind: "stay" as const,
            notes: `${s.nights} nuit${s.nights > 1 ? "s envisagées" : " envisagée"}. ${s.transfer}`,
          })),
        },
      };
      if (authority) await authority.ensureTrip(trip);
      else await withMediaDurabilityLock(async () => {
        const current = readUpcoming();
        if (current.error) throw new Error(current.error);
        if (!current.trips.some((t) => t.id === id)) {
          saveUpcomingMetadataUnlocked([...current.trips, trip]);
          window.dispatchEvent(new Event("upcoming-trips-updated"));
        }
      });
      if (location.hash === "#philippines") window.location.hash = `trip/${id}`;
    } catch (error) {
      setNotice(
        error instanceof Error
          ? error.message
          : "Impossible d’ouvrir le carnet.",
      );
    }
  }
  const filtered = useMemo(() => {
    const norm = (s: string) =>
      s
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();
    return all.filter(
      (p) =>
        (stage === "all" || p.stage === stage) &&
        (kind === "all" || p.kind === kind) &&
        (!savedOnly ||
          (data.choices[p.id] && data.choices[p.id].status !== "idea")) &&
        (!relaxed ||
          p.kind !== "activity" ||
          p.tags.some((t) =>
            ["Repos", "Culture", "Sans bateau", "Sortie courte"].includes(t),
          )) &&
        norm(`${p.name} ${p.description} ${p.tags.join(" ")}`).includes(
          norm(query),
        ),
    );
  }, [all, stage, kind, savedOnly, relaxed, query, data.choices]);
  async function update(fn: (d: FamilyState) => FamilyState) {
    try {
      if (authority) await authority.update(fn);
      else setStored({ data: saveFamily(fn), error: "" });
      setNotice("Enregistré sur cet appareil.");
      return true;
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Enregistrement impossible.");
      return false;
    }
  }
  function choose(id: string, choice: Choice, original: Choice) {
    return update((d) => {
      if (
        JSON.stringify(d.choices[id] ?? emptyChoice()) !==
        JSON.stringify(original)
      ) {
        throw new Error(
          "Cette fiche a changé dans un autre onglet. Copiez vos notes puis fermez et rouvrez la fiche pour retrouver la dernière version.",
        );
      }
      return { ...d, choices: { ...d.choices, [id]: choice } };
    });
  }
  function favorite(p: Place) {
    update((d) => {
      const c = d.choices[p.id] ?? emptyChoice();
      if (c.status === "chosen" || c.status === "booked") return d;
      return {
        ...d,
        choices: {
          ...d.choices,
          [p.id]: {
            ...c,
            status: c.status === "shortlist" ? "idea" : "shortlist",
          },
        },
      };
    });
  }
  function changeStage(id: StageId | "all") {
    setStage(id);
    setQuery("");
    setCompare([]);
  }
  function toggleCompare(id: string) {
    if (compare.includes(id)) setCompare(compare.filter((v) => v !== id));
    else if (compare.length < 3) setCompare([...compare, id]);
    else setNotice("Comparez jusqu’à trois options à la fois.");
  }
  function doExport() {
    if (stored.error) {
      downloadFile(
        localStorage.getItem(familyKey) ?? "",
        "philippines-preparation-donnees-brutes.txt",
        "text/plain",
      );
      return;
    }
    exportFamily(data);
    setNotice(
      "Copie de préparation téléchargée. Conservez-la avec vos documents de voyage.",
    );
  }
  async function exportCurrent(reading = false) {
    if (!authority && !reading) { doExport(); return; }
    try {
      const latest = authority ? await authority.read() : data;
      if (reading) exportReading(latest);
      else exportFamily(latest);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Impossible de créer la copie.");
    }
  }
  function outsideStay(p: Place) {
    const date = data.choices[p.id]?.date;
    if (!date) return false;
    const stay = stages.find((s) => s.id === p.stage)!;
    return date < stay.start || date > stay.end;
  }
  const chosen = all.find((p) => p.id === selected);
  return (
    <div className="fp-page">
      <header className="fp-plan-mast">
        <div>
          <p className="eyebrow">PHILIPPINES · FÉVRIER — MARS 2027</p>
          <h1>
            Le planning <em>du voyage.</em>
          </h1>
          <p>17 fév. — 9 mars · 21 jours · 20 nuits</p>
        </div>
        <details>
          <summary>Pourquoi ces cinq bases ?</summary>
          <p>
            À Moalboal, trois nuits laissent deux journées pleines :
            récupération et plage, puis sardines de Panagsama si la mer le
            permet. Dauin garde cinq nuits pour pouvoir reporter Apo.
          </p>
          <p>
            Une des deux nuits libérées va à San Juan : sept nuits au même hôtel
            pour séparer cascades, récif et jeux sur la plage. Bohol conserve
            trois nuits à Panglao. L’autre nuit va à Mactan : en quittant Bohol
            le 7 mars, la journée du 8 peut servir à une visite en famille ou au
            report du ferry avant le vol du 9.
          </p>
        </details>
      </header>
      <div className="fp-body">
        {stored.error && (
          <p role="alert" className="fp-error">
            {stored.error}
          </p>
        )}
        {all.some((p) => outsideStay(p)) && (
          <aside className="fp-calendar-review">
            <strong>Dates à revoir dans vos choix enregistrés</strong>
            <p>
              Le circuit a changé. Vos dates, références et paiements ont été
              conservés.
            </p>
            {all.filter(outsideStay).map((p) => (
              <button key={p.id} onClick={() => setSelected(p.id)}>
                {p.name} · {dateLabel(data.choices[p.id].date)} ↗
              </button>
            ))}
          </aside>
        )}
        <p role="status" className="fp-notice">
          {notice}
        </p>
        <nav
          id="family-content"
          className="fp-tabs"
          aria-label="Préparation familiale"
        >
          {(
            [
              ["days", "Jour par jour"],
              ["explore", "Explorer & choisir"],
              ["budget", "Notre budget"],
              ["prepare", "Avant le départ"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              aria-current={tab === id ? "page" : undefined}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
          {consultation && !canReadJournal ? (
            <a href="#tools">Préparer le transfert</a>
          ) : <button onClick={openJournal}>Notre carnet ↗</button>}
        </nav>
        {(tab === "explore" || tab === "days") && (
          <nav
            className={`fp-stages ${tab === "days" ? "fp-stage-strip" : ""}`}
            aria-label="Étapes du voyage"
          >
            <button
              className={stage === "all" ? "selected" : ""}
              onClick={() => changeStage("all")}
            >
              <span>LE VOYAGE</span>
              <strong>Tout voir</strong>
              <small>21 journées</small>
            </button>
            {stages.map((s, i) => (
              <button
                key={s.id}
                className={stage === s.id ? "selected" : ""}
                onClick={() => changeStage(s.id)}
              >
                <span>
                  0{i + 1} · {s.island}
                </span>
                <strong>{s.name}</strong>
                <small>
                  {dateLabel(s.start)} — {dateLabel(s.end)} · {s.nights} nuit
                  {s.nights > 1 ? "s" : ""}
                </small>
              </button>
            ))}
          </nav>
        )}
        {tab === "explore" && (
          <>
            <section className="fp-stage-heading">
              <div>
                <p className="eyebrow">
                  {current
                    ? `${current.island} · ${current.nights} nuit${current.nights > 1 ? "s" : ""}`
                    : "LES VISAYAS, À VOTRE RYTHME"}
                </p>
                <h2>
                  {current ? current.name : "Toutes nos escales"}
                  <em>
                    {current ? " et ses possibles." : ", toutes nos envies."}
                  </em>
                </h2>
                <p>
                  {current?.intro ??
                    "Des options à comparer, des idées à garder. Rien n’est réservé tant que vous ne l’avez pas confirmé."}
                </p>
              </div>
              <button className="fp-secondary" onClick={() => setAdding(true)}>
                ＋ Ajouter une idée
              </button>
            </section>
            {current && (
              <details className="fp-transfer">
                <summary>
                  <span>↗</span> Rejoindre {current.name}{" "}
                  <small>Transport & plan de repli</small>
                </summary>
                <p>{current.transfer}</p>
                <p>
                  <strong>Si le programme change.</strong> {current.fallback}
                </p>
                <a
                  href="https://www.oceanjet.net/"
                  target="_blank"
                  rel="noreferrer"
                >
                  Vérifier les liaisons OceanJet ↗
                </a>
              </details>
            )}
            <div className="fp-filterbar">
              <div
                className="fp-kind-filters"
                role="group"
                aria-label="Catégories"
              >
                <button
                  aria-pressed={kind === "all"}
                  onClick={() => setKind("all")}
                >
                  Tout{" "}
                  <small>
                    {
                      all.filter((p) => stage === "all" || p.stage === stage)
                        .length
                    }
                  </small>
                </button>
                {Object.entries(kindLabels).map(([id, label]) => (
                  <button
                    key={id}
                    aria-pressed={kind === id}
                    onClick={() => setKind(id as Kind)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <label className="fp-search">
                <span className="sr-only">Rechercher une option</span>
                <input
                  placeholder="Un lieu, une envie…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
            </div>
            <div className="fp-resultbar">
              <div>
                <label>
                  <input
                    type="checkbox"
                    checked={savedOnly}
                    onChange={(e) => setSavedOnly(e.target.checked)}
                  />{" "}
                  Nos favoris & choix
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={relaxed}
                    onChange={(e) => setRelaxed(e.target.checked)}
                  />{" "}
                  Activités douces / sans bateau
                </label>
              </div>
              <div className="fp-layout" aria-label="Affichage">
                {(
                  [
                    ["both", "Liste + carte"],
                    ["list", "Liste"],
                    ["map", "Carte"],
                  ] as const
                ).map(([id, l]) => (
                  <button
                    aria-pressed={layout === id}
                    onClick={() => setLayout(id)}
                    key={id}
                  >
                    {l}
                  </button>
                ))}
              </div>
            </div>
            <div className={`fp-explorer fp-view-${layout}`}>
              <section className="fp-results" aria-label="Liste des options">
                <div className="fp-list-heading">
                  <span>
                    {filtered.length} option{filtered.length !== 1 ? "s" : ""}
                  </span>
                  <small>Prix & disponibilité à confirmer</small>
                </div>
                {filtered.length === 0 ? (
                  <div className="fp-empty">
                    <h3>Un peu trop de filtres ?</h3>
                    <p>Aucune option ne correspond à cette sélection.</p>
                    <button
                      className="fp-secondary"
                      onClick={() => {
                        setKind("all");
                        setQuery("");
                        setSavedOnly(false);
                        setRelaxed(false);
                      }}
                    >
                      Réinitialiser les filtres
                    </button>
                  </div>
                ) : (
                  <div className="fp-cards">
                    {filtered.map((p) => {
                      const c = data.choices[p.id] ?? emptyChoice();
                      return (
                        <article
                          className={`fp-card ${c.status === "chosen" || c.status === "booked" ? "is-chosen" : ""}`}
                          key={p.id}
                        >
                          <div className="fp-card-top">
                            <span className={`fp-kind ${p.kind}`}>
                              {kindLabels[p.kind]}
                            </span>
                            <button
                              className="fp-heart"
                              aria-label={
                                c.status === "idea"
                                  ? `Garder ${p.name} dans les favoris`
                                  : `Retirer ${p.name} des favoris`
                              }
                              aria-pressed={c.status !== "idea"}
                              disabled={
                                c.status === "chosen" || c.status === "booked"
                              }
                              onClick={() => favorite(p)}
                            >
                              {c.status === "idea" ? "♡" : "♥"}
                            </button>
                          </div>
                          <h3>
                            <button onClick={() => setSelected(p.id)}>
                              {p.name}
                            </button>
                          </h3>
                          <p>{p.description}</p>
                          <div className="fp-tags">
                            {p.tags.map((t) => (
                              <span key={t}>{t}</span>
                            ))}
                            {stage === "all" && (
                              <span>
                                {stages.find((s) => s.id === p.stage)?.name}
                              </span>
                            )}
                          </div>
                          {c.status !== "idea" && (
                            <p className="fp-choice-label">
                              ✓ {statusLabels[c.status]}
                              {c.date ? ` · ${dateLabel(c.date)}` : ""}
                              {c.cost ? ` · ${money(Number(c.cost))}` : ""}
                            </p>
                          )}
                          <div className="fp-card-bottom">
                            <label>
                              <input
                                type="checkbox"
                                checked={compare.includes(p.id)}
                                onChange={() => toggleCompare(p.id)}
                              />{" "}
                              Comparer
                            </label>
                            <button onClick={() => setSelected(p.id)}>
                              Voir la fiche <span>↗</span>
                            </button>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
              <aside className="fp-map-aside">
                <Suspense
                  fallback={
                    <div className="fp-map-loading" role="status">
                      La carte se déplie…
                    </div>
                  }
                >
                  <FamilyMap
                    items={filtered}
                    stage={stage}
                    onSelect={setSelected}
                  />
                </Suspense>
                <div className="fp-map-caption">
                  <strong>Les bonnes idées, au bon endroit.</strong>
                  <p>
                    Choisissez un repère pour ouvrir sa fiche. Les numéros
                    regroupent les options au même endroit.
                  </p>
                </div>
              </aside>
            </div>
            {layout === "map" && (
              <details className="fp-map-list">
                <summary>
                  Liste accessible des {filtered.length} options
                </summary>
                {filtered.map((p) => (
                  <button key={p.id} onClick={() => setSelected(p.id)}>
                    {p.name} · {kindLabels[p.kind]}
                  </button>
                ))}
              </details>
            )}
            {compare.length > 0 && (
              <div className="fp-compare-bar">
                <span>
                  {compare.length} option{compare.length > 1 ? "s" : ""} à
                  comparer
                </span>
                <button
                  className="fp-primary"
                  onClick={() => setComparing(true)}
                >
                  Comparer les choix
                </button>
                <button onClick={() => setCompare([])}>Effacer</button>
              </div>
            )}
          </>
        )}
        {tab === "days" && (
          <section className="fp-days">
            {todayPlan && <button type="button" className="fp-primary field-open" aria-haspopup="dialog" onClick={() => setFieldDay(todayPlan)}>
              Aujourd’hui aux Philippines · ouvrir ma journée →
            </button>}
            <label className="fp-day-jump">
              Aller à une journée
              <select
                defaultValue=""
                key={stage}
                onChange={(e) => {
                  const card = document.getElementById(
                    "plan-" + e.target.value,
                  );
                  card?.focus({ preventScroll: true });
                  card?.scrollIntoView({ block: "start" });
                }}
              >
                <option value="">Choisir une date…</option>
                {daily
                  .filter((d) => stage === "all" || d.stage === stage)
                  .map((d) => (
                    <option key={d.date} value={d.date}>
                      {dateLabel(d.date)} · {d.title}
                    </option>
                  ))}
              </select>
            </label>
            {daily
              .filter((d) => stage === "all" || d.stage === stage)
              .map((day) => {
                const { date, stage: id, title, photo } = day;
                const s = stages.find((s) => s.id === id)!;
                const options = all.filter(
                  (p) =>
                    data.choices[p.id]?.date === date &&
                    data.choices[p.id]?.status !== "idea",
                );
                return (
                  <article
                    key={date}
                    id={`plan-${date}`}
                    tabIndex={-1}
                    className="fp-day"
                  >
                    <div className="fp-day-date">
                      <strong>{date.slice(8)}</strong>
                      <span>
                        {dateLabel(date).split(" ").slice(1).join(" ")}
                      </span>
                    </div>
                    <div>
                      <p className="eyebrow">
                        {s.name} · Jour{" "}
                        {daily.findIndex((d) => d.date === date) + 1}
                      </p>
                      <h3>{title}</h3>
                      <button className="fp-primary field-open" type="button" aria-haspopup="dialog" onClick={() => setFieldDay(day)}>
                        Ouvrir le déroulé du jour <span aria-hidden="true">→</span>
                      </button>
                      {photo && (
                        <figure className="fp-program-photo">
                          <img
                            src={`/assets/visayas/${photo}.jpg`}
                            alt={photoLabels[photo]}
                            loading={date === daily[0].date ? "eager" : "lazy"}
                          />
                          <figcaption>
                            {photoLabels[photo]} ·{" "}
                            <a
                              href={credits[photo].source}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {credits[photo].author}
                            </a>{" "}
                            ·{" "}
                            <a
                              href={credits[photo].licenseUrl}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {credits[photo].license}
                            </a>{" "}
                            · recadrage
                          </figcaption>
                        </figure>
                      )}
                      <div hidden={data.alternatives?.includes(date)}>
                        <dl className="fp-day-sequence">
                          <div>
                            <dt>Matin</dt>
                            <dd>{day.morning}</dd>
                          </div>
                          <div>
                            <dt>Après-midi</dt>
                            <dd>{day.afternoon}</dd>
                          </div>
                          <div>
                            <dt>Soir</dt>
                            <dd>{day.evening}</dd>
                          </div>
                        </dl>
                      </div>
                      <aside className="fp-day-backup">
                        <strong>
                          {data.alternatives?.includes(date)
                            ? "Alternative retenue pour la journée"
                            : "Alternative du jour"}
                        </strong>
                        <p>{day.alternative}</p>
                        <button
                          className="fp-inline"
                          aria-pressed={!!data.alternatives?.includes(date)}
                          onClick={() =>
                            update((d) => ({
                              ...d,
                              alternatives: d.alternatives?.includes(date)
                                ? d.alternatives.filter((x) => x !== date)
                                : [...(d.alternatives ?? []), date],
                            }))
                          }
                        >
                          {data.alternatives?.includes(date)
                            ? "Revenir au programme initial"
                            : "Utiliser cette alternative"}
                        </button>
                        {data.alternatives?.includes(date) &&
                          options.length > 0 && (
                            <p>
                              Vérifier les choix datés ci-dessous auprès des
                              prestataires.
                            </p>
                          )}
                      </aside>
                      <p className="fp-sleep">
                        {date === "2027-03-09"
                          ? "Nuit en vol envisagée"
                          : "Nuit à " +
                            (id === "bohol"
                              ? "Panglao"
                              : id === "negros"
                                ? "Dauin / Zamboanguita"
                                : id === "siquijor"
                                  ? "San Juan, Siquijor"
                                  : s.name)}
                      </p>
                      {date === s.start && (
                        <TransferSheet stage={s} data={data} update={update} />
                      )}
                      <div className="fp-day-options">
                        {options.map((p) => (
                          <button key={p.id} onClick={() => setSelected(p.id)}>
                            <span className={`fp-kind ${p.kind}`}>
                              {kindLabels[p.kind]}
                            </span>
                            {p.name}
                            <small>
                              {statusLabels[data.choices[p.id].status]}
                            </small>
                          </button>
                        ))}
                      </div>
                      <DayNote
                        date={date}
                        saved={data.dayNotes[date] ?? ""}
                        onSave={(value, original) =>
                          update((d) => {
                            if ((d.dayNotes[date] ?? "") !== original)
                              throw Error(
                                "Ces notes ont changé dans un autre onglet. Copiez votre brouillon avant de recharger.",
                              );
                            return {
                              ...d,
                              dayNotes: { ...d.dayNotes, [date]: value },
                            };
                          })
                        }
                      />
                      <button
                        className="fp-inline"
                        onClick={() => {
                          setStage(id);
                          setTab("explore");
                        }}
                      >
                        Choisir parmi les alternatives de {s.name} →
                      </button>
                    </div>
                  </article>
                );
              })}
          </section>
        )}
        {tab === "budget" && (
          <section className="fp-budget">
            <div className="fp-section-title">
              <p className="eyebrow">TOUT EN EUROS, POUR NOUS QUATRE</p>
              <h2>
                Le plaisir, <em>et les comptes.</em>
              </h2>
              <p>
                Seules les options retenues ou réservées entrent dans le total,
                avec les autres dépenses ci-dessous. Les favoris restent des
                alternatives.
              </p>
            </div>
            <div className="fp-budget-metrics">
              <div>
                <span>Budget cible</span>
                <strong>{money(data.budget)}</strong>
              </div>
              <div>
                <span>Montants renseignés</span>
                <strong>{money(sums.estimated)}</strong>
              </div>
              <div>
                <span>Payé déclaré</span>
                <strong>{money(sums.paid)}</strong>
              </div>
              <div className={sums.remaining < 0 ? "over" : ""}>
                <span>
                  {sums.remaining < 0 ? "Dépassement" : "Marge non affectée"}
                </span>
                <strong>{money(Math.abs(sums.remaining))}</strong>
              </div>
            </div>
            <div className="fp-budget-progress">
              <span
                style={{
                  width: `${Math.min(100, (sums.estimated / Math.max(1, data.budget)) * 100)}%`,
                }}
              />
            </div>
            <p className="fp-fine">
              Ce n’est pas encore un coût final : {sums.kept} option(s)
              retenue(s), dont {sums.missing} sans prix. Les autres postes non
              saisis restent à chiffrer. « Payé » correspond uniquement à vos
              saisies.
            </p>
            <label className="fp-budget-target">
              Ajuster le budget cible (€)
              <input
                type="number"
                min="0"
                max="1000000"
                step="0.01"
                defaultValue={budgetOpening ?? data.budget}
                key={budgetOpening ?? data.budget}
                readOnly={budgetPending}
                onChange={() => setBudgetOpening(opening => opening ?? data.budget)}
                onBlur={async (e) => {
                  const { value, validity } = e.currentTarget;
                  const budget = Number(value);
                  if (budgetOpening === undefined || budgetSaving.current || !value || !validity.valid) return;
                  if (budget !== budgetOpening) {
                    budgetSaving.current = true;
                    setBudgetPending(true);
                    const ok = await update((d) => {
                      if (d.budget !== budgetOpening) throw Error("Le budget cible a changé dans un autre onglet. Conservez votre saisie.");
                      return { ...d, budget };
                    });
                    budgetSaving.current = false;
                    setBudgetPending(false);
                    if (!ok) return;
                  }
                  setBudgetOpening(undefined);
                }}
              />
            </label>
            <h3>Nos choix retenus</h3>
            <div
              className="fp-stage-budgets"
              aria-label="Budget des choix par étape"
            >
              {stages.map((s) => {
                const selected = all.filter(
                  (p) =>
                    p.stage === s.id &&
                    ["chosen", "booked"].includes(data.choices[p.id]?.status),
                );
                const total = selected.reduce(
                  (sum, p) => sum + Number(data.choices[p.id].cost || 0),
                  0,
                );
                const missing = selected.filter(
                  (p) => !data.choices[p.id].cost,
                ).length;
                const hotels = selected.filter(
                  (p) => p.kind === "hotel",
                ).length;
                return (
                  <article key={s.id}>
                    <h4>{s.name}</h4>
                    <strong>{money(total)}</strong>
                    <p>
                      {selected.length} choix · {missing} à chiffrer
                    </p>
                    {hotels > 1 && (
                      <p className="fp-budget-warning">
                        Plusieurs hôtels retenus : vérifiez que ces séjours se
                        cumulent vraiment.
                      </p>
                    )}
                  </article>
                );
              })}
            </div>
            <p className="fp-fine">
              Ces sous-totaux détaillent les choix ci-dessous ; les vols et
              autres dépenses restent dans leur liste séparée.
            </p>
            <div className="fp-budget-choices">
              {all
                .filter((p) =>
                  ["chosen", "booked"].includes(data.choices[p.id]?.status),
                )
                .map((p) => (
                  <button key={p.id} onClick={() => setSelected(p.id)}>
                    <span>
                      {p.name}
                      <small>
                        {statusLabels[data.choices[p.id].status]} ·{" "}
                        {data.choices[p.id].priceType === "estimate"
                          ? "Estimation"
                          : data.choices[p.id].priceType === "quote"
                            ? "Devis"
                            : "Prix confirmé par vous"}
                      </small>
                    </span>
                    <strong>
                      {data.choices[p.id].cost
                        ? money(Number(data.choices[p.id].cost))
                        : "À chiffrer"}{" "}
                      ↗
                    </strong>
                  </button>
                ))}
              {!sums.kept && (
                <p>
                  Aucun choix retenu pour l’instant. Ouvrez une fiche pour
                  sélectionner une option et renseigner son montant familial.
                </p>
              )}
            </div>
            <h3>Vols, transports et autres dépenses</h3>
            <p className="fp-fine">
              Ne ressaisissez pas ici un montant déjà renseigné dans une fiche.
            </p>
            {expenseRows.map((e) => (
              <form
                className="fp-expense"
                key={`${e.id}-${e.cost}-${e.paid}-${e.label}-${e.confirmed}`}
                onChange={() => setExpenseDrafts(drafts => Object.hasOwn(drafts, e.id) ? drafts : { ...drafts, [e.id]: e })}
                onSubmit={async (event) => {
                  event.preventDefault();
                  if (expenseSaves.current.has(e.id)) return;
                  const f = new FormData(event.currentTarget);
                  const next = {
                    ...e,
                    label: String(f.get("label")).trim(),
                    cost: Number(f.get("cost")),
                    paid: Number(f.get("paid")),
                    confirmed: f.get("confirmed") === "on",
                  };
                  if (next.paid > next.cost) {
                    setNotice("Le montant payé ne peut pas dépasser le total.");
                    return;
                  }
                  expenseSaves.current.add(e.id);
                  setPendingExpenses(ids => [...ids, e.id]);
                  const ok = await update((d) => {
                    if (JSON.stringify(d.expenses.find(x => x.id === e.id)) !== JSON.stringify(e)) {
                      throw Error("Cette dépense a changé ou a été retirée dans un autre onglet.");
                    }
                    return { ...d, expenses: d.expenses.map(x => x.id === e.id ? next : x) };
                  });
                  expenseSaves.current.delete(e.id);
                  setPendingExpenses(ids => ids.filter(id => id !== e.id));
                  if (ok) clearExpenseDraft(e.id);
                }}
              >
                <label>
                  Poste
                  <input
                    name="label"
                    required
                    maxLength={160}
                    defaultValue={e.label}
                    readOnly={pendingExpenses.includes(e.id)}
                  />
                </label>
                <label>
                  Total familial (€)
                  <input
                    name="cost"
                    required
                    type="number"
                    min="0"
                    max="1000000"
                    step="0.01"
                    defaultValue={e.cost}
                    readOnly={pendingExpenses.includes(e.id)}
                  />
                </label>
                <label>
                  Payé (€)
                  <input
                    name="paid"
                    required
                    type="number"
                    min="0"
                    max="1000000"
                    step="0.01"
                    defaultValue={e.paid}
                    readOnly={pendingExpenses.includes(e.id)}
                  />
                </label>
                <label className="fp-check-inline">
                  <input
                    type="checkbox"
                    name="confirmed"
                    defaultChecked={e.confirmed}
                    disabled={pendingExpenses.includes(e.id)}
                  />{" "}
                  Prix confirmé
                </label>
                <button className="fp-secondary" type="submit" disabled={pendingExpenses.includes(e.id)}>
                  Enregistrer
                </button>
                <button
                  type="button"
                  aria-label={`Retirer ${e.label}`}
                  disabled={pendingExpenses.includes(e.id)}
                  onClick={async () => {
                    if (window.confirm(`Retirer « ${e.label} » du budget ?`))
                      if (await update((d) => {
                        if (JSON.stringify(d.expenses.find(x => x.id === e.id)) !== JSON.stringify(e)) {
                          throw Error("Cette dépense a changé dans un autre onglet. Vérifiez-la avant de la retirer.");
                        }
                        return { ...d, expenses: d.expenses.filter(x => x.id !== e.id) };
                      })) clearExpenseDraft(e.id);
                  }}
                >
                  Retirer
                </button>
              </form>
            ))}
            <button
              className="fp-secondary"
              onClick={() =>
                update((d) => ({
                  ...d,
                  expenses: [
                    ...d.expenses,
                    {
                      id: createId(),
                      label: "Nouveau poste à préciser",
                      cost: 0,
                      paid: 0,
                      confirmed: false,
                    },
                  ],
                }))
              }
            >
              ＋ Ajouter une dépense
            </button>
            <details className="fp-envelope">
              <summary>Notre enveloppe de départ · 10 500 €</summary>
              <p>
                Répartition indicative initiale, avant devis et confirmations :
                vols 2 577,96 € · hébergements 2 800 € · repas 1 470 € ·
                transports 900 € · activités 900 € · transit/sièges/bagages 500
                € · assurance/connectivité/divers 300 € · réserve 1 052,04 €.
                Ces enveloppes ne s’ajoutent pas automatiquement au total.
              </p>
            </details>
          </section>
        )}
        {tab === "prepare" && (
          <section className="fp-prepare">
            <div className="fp-section-title">
              <p className="eyebrow">PARTIR L’ESPRIT LÉGER</p>
              <h2>
                Les petits détails <em>qui changent tout.</em>
              </h2>
              <p>
                {data.checks.length} / {tasks.length} préparatifs terminés
              </p>
            </div>
            <section className="fp-next-decisions">
              <h3>Nos trois prochaines décisions</h3>
              {tasks
                .filter(([id]) => !data.checks.includes(id))
                .slice(0, 3)
                .map(([id, title, action]) => (
                  <article key={id}>
                    <strong>{title}</strong>
                    <p>{action}</p>
                    <DecisionForm id={id} data={data} update={update} />
                    <button
                      className="fp-inline"
                      onClick={() =>
                        document.getElementById("task-" + id)?.focus()
                      }
                    >
                      Ouvrir le préparatif
                    </button>
                  </article>
                ))}
              {data.checks.length === tasks.length && (
                <p>Préparatifs terminés.</p>
              )}
            </section>
            <div className="fp-checklist">
              {tasks.map(([id, title, desc], i) => (
                <label
                  className={data.checks.includes(id) ? "done" : ""}
                  key={id}
                >
                  <input
                    type="checkbox"
                    id={"task-" + id}
                    checked={data.checks.includes(id)}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      update((d) => ({
                        ...d,
                        checks: checked
                          ? [...new Set([...d.checks, id])]
                          : d.checks.filter((v) => v !== id),
                      }));
                    }}
                  />
                  <span>
                    <small>{String(i + 1).padStart(2, "0")}</small>
                    <strong>{title}</strong>
                    <p>{desc}</p>
                  </span>
                </label>
              ))}
            </div>
            <div className="fp-backup-panel">
              <FlightCard data={data} update={update} />
              <h3>Transferts de porte à porte</h3>
              {stages.map((s) => (
                <TransferSheet
                  key={s.id}
                  stage={s}
                  data={data}
                  update={update}
                />
              ))}
            </div>
            <div className="fp-backup-panel">
              <h3>Votre préparation vous accompagne.</h3>
              <p>
                Choix, prix, notes et checklist sont enregistrés dans ce
                navigateur. Exportez ce dossier pour le conserver ou le
                transférer sur l’autre téléphone. Cette préparation dispose de
                son propre fichier JSON, distinct du ZIP des carnets.
              </p>
              <div className="fp-backup-actions">
                <button className="fp-primary" onClick={() => void exportCurrent()}>
                  Exporter la préparation
                </button>
                {!authority && <button
                  className="fp-secondary"
                  onClick={() => file.current?.click()}
                >
                  Importer une préparation
                </button>}
                <button
                  className="fp-secondary"
                  disabled={!!stored.error}
                  onClick={() => void exportCurrent(true)}
                >
                  Télécharger la copie de lecture
                </button>
              </div>
              {!authority && <input
                ref={file}
                className="fp-file"
                type="file"
                accept=".json,application/json"
                aria-label="Importer un fichier de préparation"
                onChange={async (e) => {
                  const selected = e.target.files?.[0];
                  if (!selected) return;
                  try {
                    if (selected.size > 2000000)
                      throw Error("Fichier trop volumineux.");
                    setStaged(parseFamilyExport(await selected.text()));
                    setImportConfirmed(false);
                  } catch (error) {
                    setNotice(
                      error instanceof Error
                        ? error.message
                        : "Fichier illisible.",
                    );
                  } finally {
                    e.target.value = "";
                  }
                }}
              />}
              <OfflineAccess />
            </div>
            <div className="fp-source-links">
              <a
                href="https://www.diplomatie.gouv.fr/fr/information-par-pays/philippines/"
                target="_blank"
                rel="noreferrer"
              >
                Conseils France Diplomatie ↗
              </a>
              <a
                href="https://etravel.gov.ph/"
                target="_blank"
                rel="noreferrer"
              >
                eTravel officiel ↗
              </a>
              <a
                href="https://www.oceanjet.net/"
                target="_blank"
                rel="noreferrer"
              >
                Traversées OceanJet ↗
              </a>
            </div>
          </section>
        )}
        <div className="fp-topline">
          <p>
            <i />
            Votre espace de préparation <span>· sauvegarde locale</span>
          </p>
          <div>
            <button onClick={() => void exportCurrent()}>Exporter</button>
            <button
              onClick={() => void exportCurrent(true)}
              disabled={!!stored.error}
            >
              Copie de lecture ↗
            </button>
          </div>
        </div>
        <footer className="fp-local-footer">
          <span>Un soir là-bas · préparer, vivre, raconter.</span>
          <p>
            Propositions à adapter · 2 adultes, enfants de 5 et 8 ans · aucun
            vol intérieur.
            <br />
            Aucun tarif ni disponibilité 2027 confirmé automatiquement. Vos
            décisions restent sur cet appareil.
          </p>
          <a href="#carnet">Retrouver mes carnets →</a>
        </footer>
      </div>
      {fieldDay && (
        <Modal key={fieldDay.date} title={fieldDay.title} close={() => setFieldDay(null)}>
          <FieldDay day={fieldDay} data={data} move={setFieldDay} />
        </Modal>
      )}
      {chosen && (
        <ChoiceEditor
          key={chosen.id}
          place={chosen}
          choice={data.choices[chosen.id] ?? emptyChoice()}
          onSave={(c, original) => choose(chosen.id, c, original)}
          close={() => setSelected(null)}
          editPlace={
            chosen.id.startsWith("custom-")
              ? () => {
                  setEditingPlace(chosen);
                  setSelected(null);
                  setAdding(true);
                }
              : undefined
          }
          removePlace={
            chosen.id.startsWith("custom-")
              ? async () => {
                  if (
                    !window.confirm(
                      `Supprimer « ${chosen.name} », ses notes et ses montants de cette préparation ?`,
                    )
                  )
                    return;
                  if (
                    await update((d) => {
                      if (JSON.stringify(d.custom.find(p => p.id === chosen.id)) !== JSON.stringify(chosen) ||
                          JSON.stringify(d.choices[chosen.id]) !== JSON.stringify(data.choices[chosen.id])) {
                        throw new Error("Ce lieu a changé dans un autre onglet. Vérifiez sa fiche avant de le retirer.");
                      }
                      const choices = { ...d.choices };
                      delete choices[chosen.id];
                      return {
                        ...d,
                        choices,
                        custom: d.custom.filter((p) => p.id !== chosen.id),
                      };
                    })
                  ) {
                    setSelected(null);
                    setCompare((ids) => ids.filter((id) => id !== chosen.id));
                  }
                }
              : undefined
          }
        />
      )}
      {adding && (
        <AddPlace
          stage={editingPlace?.stage ?? (stage === "all" ? "moalboal" : stage)}
          initial={editingPlace}
          onAdd={(p) =>
            update((d) => {
              if (editingPlace && JSON.stringify(d.custom.find(item => item.id === p.id)) !== JSON.stringify(editingPlace)) {
                throw new Error("Ce lieu a changé ou a été supprimé dans un autre onglet.");
              }
              const nextStage = stages.find((s) => s.id === p.stage)!;
              const old = d.choices[p.id];
              return {
                ...d,
                custom: editingPlace
                  ? d.custom.map((item) => (item.id === p.id ? p : item))
                  : [...d.custom, p],
                choices:
                  old?.date &&
                  (old.date < nextStage.start || old.date > nextStage.end)
                    ? { ...d.choices, [p.id]: { ...old, date: "" } }
                    : d.choices,
              };
            })
          }
          close={() => {
            setAdding(false);
            setEditingPlace(undefined);
          }}
        />
      )}
      {comparing && (
        <Modal
          title="Trouver notre préférence"
          close={() => setComparing(false)}
        >
          <p>
            Comparer aide à choisir ; la disponibilité reste à vérifier pour vos
            dates.
          </p>
          <div className="fp-comparison">
            {compare
              .map((id) => all.find((p) => p.id === id))
              .filter((p): p is Place => !!p)
              .map((p) => (
                <article key={p.id}>
                  <span className={`fp-kind ${p.kind}`}>
                    {kindLabels[p.kind]}
                  </span>
                  <h3>{p.name}</h3>
                  <strong>Pourquoi y aller</strong>
                  <p>{p.description}</p>
                  <strong>En famille</strong>
                  <p>{p.family}</p>
                  <strong>À vérifier</strong>
                  <p>{p.caution}</p>
                  {p.kind === "hotel" && (
                    <>
                      <strong>Couchages</strong>
                      <p>{data.choices[p.id]?.room || "À demander"}</p>
                      <strong>Services inclus</strong>
                      <p>{data.choices[p.id]?.included || "À demander"}</p>
                      <strong>Annulation gratuite jusqu’au</strong>
                      <p>
                        {data.choices[p.id]?.cancelBy
                          ? dateLabel(data.choices[p.id].cancelBy!)
                          : "À vérifier"}
                      </p>
                    </>
                  )}
                  <strong>Prix pour quatre</strong>
                  <p>
                    {data.choices[p.id]?.cost
                      ? money(Number(data.choices[p.id].cost))
                      : (p.price ?? "Devis à obtenir")}
                  </p>
                  <button
                    className="fp-primary"
                    onClick={() => {
                      setComparing(false);
                      setSelected(p.id);
                    }}
                  >
                    Ouvrir ce choix
                  </button>
                </article>
              ))}
          </div>
        </Modal>
      )}
      {!authority && staged && (
        <Modal
          title="Restaurer cette préparation ?"
          close={() => setStaged(null)}
        >
          <p>
            Ce fichier contient {Object.keys(staged.choices).length} choix,{" "}
            {staged.custom.length} lieux personnels, {staged.checks.length}{" "}
            préparatifs cochés et {staged.expenses.length} autres dépenses. Il
            remplacera la préparation familiale sur cet appareil. Les carnets ne
            sont pas concernés.
          </p>
          <button
            className="fp-secondary"
            onClick={() => {
              doExport();
              backupSnapshot.current = localStorage.getItem(familyKey);
              setImportConfirmed(true);
            }}
          >
            1. Télécharger la copie actuelle
          </button>
          <p className="fp-fine">
            Conservez et vérifiez ce fichier avant de continuer. Il n’y a pas de
            fusion automatique entre les téléphones.
          </p>
          <button
            className="fp-primary"
            disabled={!importConfirmed}
            onClick={() => {
              try {
                if (
                  localStorage.getItem(familyKey) !== backupSnapshot.current
                ) {
                  setImportConfirmed(false);
                  setNotice(
                    "La préparation a changé depuis la copie. Téléchargez une nouvelle sauvegarde avant de remplacer les données.",
                  );
                  return;
                }

                localStorage.setItem(familyKey, JSON.stringify(staged));
                setStored({ data: staged, error: "" });
                window.dispatchEvent(new Event("family-planner-updated"));
                setStaged(null);
                setNotice("Préparation restaurée.");
              } catch {
                setNotice(
                  "Restauration impossible : le stockage est indisponible.",
                );
              }
            }}
          >
            2. Remplacer par la préparation importée
          </button>
        </Modal>
      )}
    </div>
  );
}
