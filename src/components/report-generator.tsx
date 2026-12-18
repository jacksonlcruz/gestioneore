"use client"

import { Fragment, useEffect, useMemo, useState } from "react"
import { PDFDownloadLink } from "@react-pdf/renderer"
import { Building2, Check, Download, Pencil, RotateCcw, User, X } from "lucide-react"

import { createClient } from "@/lib/supabase/client"
import type { Database } from "@/types/database.types"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Label } from "@/components/ui/label"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Badge } from "@/components/ui/badge"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { AutocompleteInput } from "@/components/ui/autocomplete-input"
import {
  EmployeeReportPDF,
  type EmployeeReportRow,
  type WorkerReportData,
} from "@/components/pdf/employee-report-pdf"
import {
  ClientReportPDF,
  type ClientReportRow,
  type ExtraCostRow,
  type ClientReportData,
  groupRowsByDate,
} from "@/components/pdf/client-report-pdf"
import { toast } from "@/components/ui/toast"
import {
  groupDuplicateEntries,
  toDurationHours,
  type GroupableRecord,
} from "@/lib/registri-utils"

type Client = Database["public"]["Tables"]["clients"]["Row"]
type Freelancer = Database["public"]["Tables"]["freelancers"]["Row"]
type Profile = Omit<Database["public"]["Tables"]["profiles"]["Row"], "email">

type Worker = {
  id: string
  name: string
  type: "employee" | "freelancer"
}

type PeriodType = "mensile" | "giornaliero" | "personalizzato"

const MONTHS_IT = [
  "Gennaio",
  "Febbraio",
  "Marzo",
  "Aprile",
  "Maggio",
  "Giugno",
  "Luglio",
  "Agosto",
  "Settembre",
  "Ottobre",
  "Novembre",
  "Dicembre",
]

function currentMonthLabel(): string {
  const now = new Date()
  return `${MONTHS_IT[now.getMonth()]} ${now.getFullYear()}`
}

function currentDateISO(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`
}

function parseMonthLabel(label: string): { month: number; year: number } {
  const parts = label.split(" ")
  const month = MONTHS_IT.indexOf(parts[0])
  const year = Number(parts[1])
  return { month, year }
}

function monthBounds(label: string): { start: string; end: string } {
  const { month, year } = parseMonthLabel(label)
  const start = `${year}-${String(month + 1).padStart(2, "0")}-01`
  const endDate = new Date(year, month + 1, 0)
  const end = `${year}-${String(month + 1).padStart(2, "0")}-${String(endDate.getDate()).padStart(2, "0")}`
  return { start, end }
}

function formatTime(time: string): string {
  return time.slice(0, 5)
}

function formatDateDDMMYYYY(isoDate: string): string {
  const [year, month, day] = isoDate.split("-")
  return `${day}/${month}/${year}`
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // remove acentos
    .replace(/[^a-z0-9 -]/g, "") // remove caracteres especiais
    .trim()
    .replace(/\s+/g, "-") // substitui espaços por hífens
    .replace(/-+/g, "-")
}

function generateReportFileName(
  type: "employee" | "client",
  monthLabel: string, // ex: "Settembre 2026"
  selectedNames: string[]
): string {
  const parts = monthLabel.toLowerCase().split(" ")
  const month = parts[0] ?? "mese"
  const year = parts[1] ?? "2026"

  let namePart = ""
  if (selectedNames.length === 1) {
    namePart = slugify(selectedNames[0])
  } else if (type === "employee") {
    namePart = "tutti-i-lavoratori"
  } else {
    namePart = "tutti-i-clienti"
  }

  return `report-mensile-${month}-${year}-${namePart}.pdf`
}

function formatPeriodLabel(
  type: PeriodType,
  monthLabel: string,
  date: string,
  startDate: string,
  endDate: string
): string {
  switch (type) {
    case "mensile":
      return `Mese: ${monthLabel}`
    case "giornaliero":
      return `Data: ${formatDateDDMMYYYY(date)}`
    case "personalizzato":
      return `Periodo: ${formatDateDDMMYYYY(startDate)} - ${formatDateDDMMYYYY(endDate)}`
  }
}



function groupClientRecords(
  records: Array<{
    client_id: string
    date: string
    start_time: string
    end_time: string
    observation: string | null
    service_participants: Array<{
      start_time: string | null
      end_time: string | null
      profiles: { full_name: string | null } | null
      freelancers: { name: string } | null
    }>
  }>
): ClientReportRow[] {
  // Reuse the shared utility to consolidate legacy duplicate slots
  // (client_id + date + start_time + end_time): unique participants and
  // notes joined with " | ". The slot hours shown are the general service ones.
  const groupable = records.map((r) => ({
    client_id: r.client_id,
    date: r.date,
    start_time: r.start_time,
    end_time: r.end_time,
    observation: r.observation,
    participants: r.service_participants.map((p) => {
      if (p.profiles?.full_name) return p.profiles.full_name
      if (p.freelancers?.name) return p.freelancers.name
      return "Sconosciuto"
    }),
  }))

  const grouped = groupDuplicateEntries(groupable)

  // Build a lookup of the total real man-hours per consolidated slot key so we
  // assign to each displayed row the actual sum of every participant's own
  // duration (falling back to the service slot hours when a member has no
  // individual time). For legacy duplicate records sharing the same key we keep
  // the maximum, so the shift is not counted twice.
  const totalsByKey = new Map<string, number>()
  for (const r of records) {
    const key = `${r.client_id}|${r.date}|${r.start_time}|${r.end_time}`
    const total = r.service_participants.reduce((sum, p) => {
      const pStart = p.start_time || r.start_time
      const pEnd = p.end_time || r.end_time
      return sum + toDurationHours(pStart, pEnd)
    }, 0)
    totalsByKey.set(key, Math.max(totalsByKey.get(key) ?? 0, total))
  }

  return grouped.map((g) => {
    const key = `${g.client_id}|${g.date}|${g.start_time}|${g.end_time}`
    return {
      date: formatDateDDMMYYYY(g.date),
      participants: g.participants,
      startTime: formatTime(g.start_time),
      endTime: formatTime(g.end_time),
      durationHours: totalsByKey.get(key) ?? g.durationHours,
      observation: g.observation,
    }
  })
}

function getPeriodBounds(
  type: PeriodType,
  monthLabel: string,
  singleDate: string,
  startDate: string,
  endDate: string
): { start: string; end: string } {
  switch (type) {
    case "mensile":
      return monthBounds(monthLabel)
    case "giornaliero":
      return { start: singleDate, end: singleDate }
    case "personalizzato":
      return { start: startDate, end: endDate }
  }
}

export function ReportGenerator() {
  const supabase = useMemo(() => createClient(), [])

  const [clients, setClients] = useState<Client[]>([])
  const [profiles, setProfiles] = useState<Profile[]>([])
  const [freelancers, setFreelancers] = useState<Freelancer[]>([])

  // Employee report state
  const [employeePeriodType, setEmployeePeriodType] = useState<PeriodType>("mensile")
  const [employeeMonth, setEmployeeMonth] = useState(currentMonthLabel())
  const [employeeDate, setEmployeeDate] = useState(currentDateISO())
  const [employeeStartDate, setEmployeeStartDate] = useState(currentDateISO())
  const [employeeEndDate, setEmployeeEndDate] = useState(currentDateISO())
  const [selectedWorkerIds, setSelectedWorkerIds] = useState<Set<string>>(new Set())
  const [workerDataMap, setWorkerDataMap] = useState<Map<string, EmployeeReportRow[]>>(new Map())
  const [employeeLoaded, setEmployeeLoaded] = useState(false)

  // Client report state
  const [clientPeriodType, setClientPeriodType] = useState<PeriodType>("mensile")
  const [clientMonth, setClientMonth] = useState(currentMonthLabel())
  const [clientDate, setClientDate] = useState(currentDateISO())
  const [clientStartDate, setClientStartDate] = useState(currentDateISO())
  const [clientEndDate, setClientEndDate] = useState(currentDateISO())
  const [selectedClientIds, setSelectedClientIds] = useState<Set<string>>(new Set())
  const [clientDataMap, setClientDataMap] = useState<Map<string, ClientReportRow[]>>(new Map())
  const [clientExtraCostsMap, setClientExtraCostsMap] = useState<Map<string, ExtraCostRow[]>>(new Map())
  const [clientLoaded, setClientLoaded] = useState(false)
  const [isAdmin, setIsAdmin] = useState(false)
  const [hideTimes, setHideTimes] = useState(false)
  const [hideAmounts, setHideAmounts] = useState(false)

  // Editable client report state (local, no Supabase)
  const [editableClientDataMap, setEditableClientDataMap] = useState<Map<string, ClientReportRow[]> | null>(null)
  const [editDialogOpen, setEditDialogOpen] = useState(false)
  const [editDialogClientId, setEditDialogClientId] = useState<string | null>(null)
  const [editDialogRowIndex, setEditDialogRowIndex] = useState<number | null>(null)
  const [editForm, setEditForm] = useState({
    startTime: "",
    endTime: "",
    observation: "",
    durationHours: 0,
  })
  const [originalClientDataMap, setOriginalClientDataMap] = useState<Map<string, ClientReportRow[]> | null>(null)

  const workers: Worker[] = useMemo(() => {
    const employeeWorkers = profiles
      .filter((p) => p.full_name)
      .map((p) => ({
        id: `emp:${p.id}`,
        name: p.full_name!,
        type: "employee" as const,
      }))
    const freelancerWorkers = freelancers.map((f) => ({
      id: `frl:${f.id}`,
      name: f.name,
      type: "freelancer" as const,
    }))
    return [...employeeWorkers, ...freelancerWorkers].sort((a, b) =>
      a.name.localeCompare(b.name)
    )
  }, [profiles, freelancers])

  const workerItems = useMemo(
    () =>
      workers.map((w) => ({
        label: w.type === "freelancer" ? `${w.name} (Collaboratore)` : w.name,
        value: w.id,
      })),
    [workers]
  )

  const clientItems = useMemo(
    () =>
      clients.map((c) => ({
        label: c.name,
        value: c.id,
      })),
    [clients]
  )

  useEffect(() => {
    const loadData = async () => {
      const [clientsRes, profilesRes, freelancersRes] = await Promise.all([
        supabase.from("clients").select("*").order("name"),
        supabase.from("profiles").select("id, full_name, username, role, is_active, created_at").order("full_name"),
        supabase.from("freelancers").select("*").order("name"),
      ])
      if (clientsRes.data) setClients(clientsRes.data)
      if (profilesRes.data) setProfiles(profilesRes.data)
      if (freelancersRes.data) setFreelancers(freelancersRes.data)
    }
    loadData()
  }, [supabase])

  function addWorker(id: string) {
    setSelectedWorkerIds((prev) => {
      const next = new Set(prev)
      next.add(id)
      return next
    })
  }

  function removeWorker(id: string) {
    setSelectedWorkerIds((prev) => {
      const next = new Set(prev)
      next.delete(id)
      return next
    })
  }

  function selectAllWorkers() {
    setSelectedWorkerIds(new Set(workers.map((w) => w.id)))
  }

  function deselectAllWorkers() {
    setSelectedWorkerIds(new Set())
  }

  function addClient(id: string) {
    setSelectedClientIds((prev) => {
      const next = new Set(prev)
      next.add(id)
      return next
    })
  }

  function removeClient(id: string) {
    setSelectedClientIds((prev) => {
      const next = new Set(prev)
      next.delete(id)
      return next
    })
  }

  function selectAllClients() {
    setSelectedClientIds(new Set(clients.map((c) => c.id)))
  }

  function deselectAllClients() {
    setSelectedClientIds(new Set())
  }

  const employeePeriodLabel = formatPeriodLabel(
    employeePeriodType,
    employeeMonth,
    employeeDate,
    employeeStartDate,
    employeeEndDate
  )

  const clientPeriodLabel = formatPeriodLabel(
    clientPeriodType,
    clientMonth,
    clientDate,
    clientStartDate,
    clientEndDate
  )

  const employeeDateInvalid =
    employeePeriodType === "personalizzato" &&
    employeeEndDate < employeeStartDate

  const clientDateInvalid =
    clientPeriodType === "personalizzato" &&
    clientEndDate < clientStartDate

  // Load employee data for all selected workers
  useEffect(() => {
    if (selectedWorkerIds.size === 0) {
      setWorkerDataMap(new Map())
      setEmployeeLoaded(true)
      return
    }

    let cancelled = false

    const run = async () => {
      setEmployeeLoaded(false)
      const { start, end } = getPeriodBounds(
        employeePeriodType,
        employeeMonth,
        employeeDate,
        employeeStartDate,
        employeeEndDate
      )

      const { data: records, error } = await supabase
        .from("service_records")
        .select(
          "*, clients(name), service_participants(profile_id, freelancer_id, start_time, end_time)"
        )
        .gte("date", start)
        .lte("date", end)
        .order("date", { ascending: true })
        .order("start_time", { ascending: true })

      if (cancelled) return

      if (error) {
        toast.add({
          title: "Errore",
          description: "Impossibile caricare i dati del report",
          type: "error",
        })
        setWorkerDataMap(new Map())
        setEmployeeLoaded(true)
        return
      }

      const map = new Map<string, EmployeeReportRow[]>()
      const allRecords = (records ?? []) as Array<{
        client_id: string
        date: string
        start_time: string
        end_time: string
        observation: string | null
        clients: { name: string } | null
        service_participants: Array<{
          profile_id: string | null
          freelancer_id: string | null
          start_time: string | null
          end_time: string | null
        }>
      }>

      // Lookup table to resolve client names once.
      const clientNames = new Map<string, string>()
      for (const r of allRecords) {
        if (r.client_id && !clientNames.has(r.client_id)) {
          clientNames.set(r.client_id, r.clients?.name ?? "-")
        }
      }

      for (const wid of selectedWorkerIds) {
        const [type, id] = wid.split(":")

        // Use the participant's own start/end hours when available, falling
        // back to the service record's general hours otherwise. This ensures
        // each worker's monthly total reflects only their individual shift.
        const matchingRecords: GroupableRecord[] = []
        for (const r of allRecords) {
          const participant = r.service_participants.find((p) =>
            type === "emp"
              ? p.profile_id === id
              : p.freelancer_id === id
          )
          if (!participant) continue
          matchingRecords.push({
            client_id: r.client_id,
            date: r.date,
            start_time: participant.start_time ?? r.start_time,
            end_time: participant.end_time ?? r.end_time,
            observation: r.observation,
          })
        }

        // Deduplicate legacy duplicate shifts for this single employee:
        // entries matching date + client + start_time + end_time are merged
        // (notes joined with " | ") and the slot duration is counted once.
        const rows = groupDuplicateEntries(matchingRecords).map((g) => ({
          date: formatDateDDMMYYYY(g.date),
          clientName: clientNames.get(g.client_id) ?? "-",
          startTime: formatTime(g.start_time),
          endTime: formatTime(g.end_time),
          durationHours: g.durationHours,
          observation: g.observation,
        }))
        map.set(wid, rows)
      }
      setWorkerDataMap(map)
      setEmployeeLoaded(true)
    }

    run()
    return () => {
      cancelled = true
    }
  }, [supabase, selectedWorkerIds, employeePeriodType, employeeMonth, employeeDate, employeeStartDate, employeeEndDate])

  // Load current user role
  useEffect(() => {
    const loadUser = async () => {
      const {
        data: { user },
      } = await supabase.auth.getUser()
      if (!user) return
      const { data: profile } = await supabase
        .from("profiles")
        .select("role")
        .eq("id", user.id)
        .single()
      if (profile) {
        setIsAdmin(profile.role?.toLowerCase() === "admin")
      }
    }
    loadUser()
  }, [supabase])

  // Load client data for all selected clients
  useEffect(() => {
    if (selectedClientIds.size === 0) {
      setClientDataMap(new Map())
      setClientLoaded(true)
      return
    }

    let cancelled = false

    const run = async () => {
      setClientLoaded(false)
      const { start, end } = getPeriodBounds(
        clientPeriodType,
        clientMonth,
        clientDate,
        clientStartDate,
        clientEndDate
      )

      const [recordsRes, extraCostsRes] = await Promise.all([
        supabase
          .from("service_records")
          .select(
            "client_id, date, start_time, end_time, observation, clients(name), service_participants(profile_id, freelancer_id, start_time, end_time, profiles(full_name), freelancers(name))"
          )
          .in("client_id", Array.from(selectedClientIds))
          .gte("date", start)
          .lte("date", end)
          .order("date", { ascending: true })
          .order("start_time", { ascending: true }),
        supabase
          .from("extra_costs")
          .select("*")
          .in("client_id", Array.from(selectedClientIds))
          .gte("date", start)
          .lte("date", end)
          .order("date", { ascending: true }),
      ])

      if (cancelled) return

      if (recordsRes.error) {
        toast.add({
          title: "Errore",
          description: "Impossibile caricare i dati del report",
          type: "error",
        })
        setClientDataMap(new Map())
        setClientLoaded(true)
        return
      }

      const allRecords = (recordsRes.data ?? []) as Array<{
        client_id: string
        date: string
        start_time: string
        end_time: string
        observation: string | null
        clients: { name: string } | null
        service_participants: Array<{
          start_time: string | null
          end_time: string | null
          profiles: { full_name: string | null } | null
          freelancers: { name: string } | null
        }>
      }>

      const map = new Map<string, ClientReportRow[]>()
      for (const cid of selectedClientIds) {
        const matchingRecords = allRecords.filter((r) => r.client_id === cid)
        const rows = groupClientRecords(matchingRecords)
        map.set(cid, rows)
      }
      setClientDataMap(map)
      setOriginalClientDataMap(new Map(map))
      setEditableClientDataMap(null)

      // Carrega os custos extras por cliente
      const allExtraCosts = (extraCostsRes.data ?? []) as Array<{
        client_id: string
        date: string
        description: string
        amount: number
      }>
      const extraCostsMap = new Map<string, ExtraCostRow[]>()
      for (const cid of selectedClientIds) {
        const matchingCosts = allExtraCosts
          .filter((c) => c.client_id === cid)
          .map((c) => ({
            date: formatDateDDMMYYYY(c.date),
            description: c.description,
            amount: Number(c.amount),
          }))
        extraCostsMap.set(cid, matchingCosts)
      }
      setClientExtraCostsMap(extraCostsMap)

      setClientLoaded(true)
    }

    run()
    return () => {
      cancelled = true
    }
  }, [supabase, selectedClientIds, clientPeriodType, clientMonth, clientDate, clientStartDate, clientEndDate])

  // Build worker data for PDF
  const workersData: WorkerReportData[] = useMemo(() => {
    return Array.from(selectedWorkerIds)
      .map((wid) => {
        const worker = workers.find((w) => w.id === wid)
        if (!worker) return null
        return {
          workerName: worker.name,
          workerType: worker.type,
          periodLabel: employeePeriodLabel,
          rows: workerDataMap.get(wid) ?? [],
        }
      })
      .filter((d): d is WorkerReportData => d !== null)
  }, [selectedWorkerIds, workers, workerDataMap, employeePeriodLabel])

  // Use editable data if available, otherwise use original data
  const displayClientDataMap = editableClientDataMap ?? clientDataMap

  // Build client data for PDF (use displayClientDataMap to reflect edits)
  const clientsData: ClientReportData[] = useMemo(() => {
    return Array.from(selectedClientIds)
      .map((cid) => {
        const client = clients.find((c) => c.id === cid)
        if (!client) return null
        return {
          clientName: client.name,
          periodLabel: clientPeriodLabel,
          rows: displayClientDataMap.get(cid) ?? [],
          extraCosts: clientExtraCostsMap.get(cid) ?? [],
          hourlyRate: Number(client.hourly_rate ?? 0),
        }
      })
      .filter((d): d is ClientReportData => d !== null)
  }, [selectedClientIds, clients, displayClientDataMap, clientPeriodLabel, clientExtraCostsMap])

  // Total hours across all selected workers
  const totalAllWorkers = useMemo(() => {
    let total = 0
    for (const rows of workerDataMap.values()) {
      total += rows.reduce((sum, r) => sum + r.durationHours, 0)
    }
    return total
  }, [workerDataMap])

  // Total hours across all selected clients
  const totalAllClients = useMemo(() => {
    let total = 0
    for (const rows of clientDataMap.values()) {
      total += rows.reduce((sum, r) => sum + r.durationHours, 0)
    }
    return total
  }, [clientDataMap])

  // Total service amount across all selected clients (hours × each client's hourly rate)
  const totalAllClientsAmount = useMemo(() => {
    let total = 0
    for (const [cid, rows] of displayClientDataMap.entries()) {
      const rate = Number(clients.find((c) => c.id === cid)?.hourly_rate ?? 0)
      total += rows.reduce((sum, r) => sum + r.durationHours, 0) * rate
    }
    return total
  }, [displayClientDataMap, clients])

  const selectedWorkersList = useMemo(
    () => workers.filter((w) => selectedWorkerIds.has(w.id)),
    [workers, selectedWorkerIds]
  )

  const selectedClientsList = useMemo(
    () => clients.filter((c) => selectedClientIds.has(c.id)),
    [clients, selectedClientIds]
  )

  function openEditDialog(cid: string, rowIndex: number) {
    const rows = displayClientDataMap.get(cid)
    if (!rows || rowIndex < 0 || rowIndex >= rows.length) return
    const row = rows[rowIndex]
    setEditDialogClientId(cid)
    setEditDialogRowIndex(rowIndex)
    setEditForm({
      startTime: row.startTime,
      endTime: row.endTime,
      observation: row.observation ?? "",
      durationHours: row.durationHours,
    })
    setEditDialogOpen(true)
  }

  // Recalcular Ore Totali quando startTime ou endTime mudam no modal
  const editDialogParticipantsCount = useMemo(() => {
    if (!editDialogClientId || editDialogRowIndex === null) return 1
    const rows = displayClientDataMap.get(editDialogClientId)
    if (!rows || editDialogRowIndex < 0 || editDialogRowIndex >= rows.length) return 1
    return rows[editDialogRowIndex].participants.length
  }, [editDialogClientId, editDialogRowIndex, displayClientDataMap])

  useEffect(() => {
    if (!editForm.startTime || !editForm.endTime) return
    const [sh, sm] = editForm.startTime.split(":").map(Number)
    const [eh, em] = editForm.endTime.split(":").map(Number)
    if (isNaN(sh) || isNaN(sm) || isNaN(eh) || isNaN(em)) return

    let diffMinutes = eh * 60 + em - (sh * 60 + sm)
    if (diffMinutes < 0) {
      diffMinutes += 24 * 60 // virada de turno
    }
    if (diffMinutes <= 0) return

    const durationHours = diffMinutes / 60
    const total = durationHours * editDialogParticipantsCount
    setEditForm((prev) => ({
      ...prev,
      durationHours: Math.round(total * 100) / 100,
    }))
  }, [editForm.startTime, editForm.endTime, editDialogParticipantsCount])

  function handleSaveEdit() {
    if (!editDialogClientId || editDialogRowIndex === null) return

    const currentMap = editableClientDataMap ?? clientDataMap
    const newMap = new Map(currentMap)
    const rows = [...(newMap.get(editDialogClientId) ?? [])]
    const row = { ...rows[editDialogRowIndex] }

    row.startTime = editForm.startTime
    row.endTime = editForm.endTime
    row.observation = editForm.observation || null
    row.durationHours = editForm.durationHours

    rows[editDialogRowIndex] = row
    newMap.set(editDialogClientId, rows)
    setEditableClientDataMap(newMap)
    setEditDialogOpen(false)
    setEditDialogClientId(null)
    setEditDialogRowIndex(null)
  }

  function handleResetOriginal() {
    if (originalClientDataMap) {
      setClientDataMap(new Map(originalClientDataMap))
    }
    setEditableClientDataMap(null)
  }

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold md:text-3xl">Generazione Report</h1>
        <p className="text-muted-foreground">
          Genera report per dipendenti, collaboratori e clienti
        </p>
      </div>

      <Tabs defaultValue="employee">
        <TabsList className="flex flex-col sm:flex-row w-full sm:w-auto bg-muted/60 p-1 rounded-xl sm:inline-flex gap-1 !h-auto">
          <TabsTrigger
            value="employee"
            className="w-full sm:w-auto !h-auto min-h-11 flex-none justify-center rounded-lg px-4 py-2.5 text-xs sm:text-sm font-medium transition-all duration-150 data-active:!bg-primary data-active:!text-primary-foreground data-active:!shadow-md !bg-transparent !text-muted-foreground hover:bg-accent/60 flex items-center gap-2"
          >
            <User className="h-4 w-4 shrink-0" />
            <span>Report per Dipendente / Collaboratore</span>
          </TabsTrigger>
          <TabsTrigger
            value="client"
            className="w-full sm:w-auto !h-auto min-h-11 flex-none justify-center rounded-lg px-4 py-2.5 text-xs sm:text-sm font-medium transition-all duration-150 data-active:!bg-emerald-400 data-active:!text-emerald-950 data-active:!shadow-md !bg-transparent !text-muted-foreground hover:bg-accent/60 flex items-center gap-2"
          >
            <Building2 className="h-4 w-4 shrink-0" />
            <span>Report per Cliente</span>
          </TabsTrigger>
        </TabsList>

        {/* Employee tab */}
        <TabsContent value="employee" className="space-y-4">
          <Card className="shadow-md border-border/50 rounded-2xl overflow-visible">
            <CardHeader className="space-y-1 pb-6">
              <CardTitle className="flex items-center gap-2.5 text-xl md:text-2xl">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10">
                  <User className="h-5 w-5 text-primary" />
                </div>
                Filtri Report Dipendenti
              </CardTitle>
              <CardDescription>
                Seleziona tipo di periodo e lavoratori per generare il report
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label className="text-sm font-medium">Tipo Periodo</Label>
                <div className="flex flex-wrap gap-2">
                  {(["mensile", "giornaliero", "personalizzato"] as PeriodType[]).map((type) => (
                    <Button
                      key={type}
                      type="button"
                      variant={employeePeriodType === type ? "secondary" : "outline"}
                      size="sm"
                      onClick={() => setEmployeePeriodType(type)}
                      className="rounded-lg"
                    >
                      {type === "mensile" ? "Mensile" : type === "giornaliero" ? "Giornaliero" : "Personalizzato"}
                    </Button>
                  ))}
                </div>
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                {employeePeriodType === "mensile" && (
                  <div className="space-y-2">
                    <Label htmlFor="employee-month" className="text-sm font-medium">Mese/Anno</Label>
                    <Input
                      id="employee-month"
                      type="month"
                      className="rounded-lg"
                      value={`${parseMonthLabel(employeeMonth).year}-${String(parseMonthLabel(employeeMonth).month + 1).padStart(2, "0")}`}
                      onChange={(e) => {
                        const [year, month] = e.target.value.split("-")
                        setEmployeeMonth(`${MONTHS_IT[Number(month) - 1]} ${year}`)
                      }}
                    />
                  </div>
                )}

                {employeePeriodType === "giornaliero" && (
                  <div className="space-y-2">
                    <Label htmlFor="employee-date" className="text-sm font-medium">Data</Label>
                    <Input
                      id="employee-date"
                      type="date"
                      className="rounded-lg"
                      value={employeeDate}
                      onChange={(e) => setEmployeeDate(e.target.value)}
                    />
                  </div>
                )}

                {employeePeriodType === "personalizzato" && (
                  <>
                    <div className="space-y-2">
                      <Label htmlFor="employee-start-date" className="text-sm font-medium">Data Inizio</Label>
                      <Input
                        id="employee-start-date"
                        type="date"
                        className="rounded-lg"
                        value={employeeStartDate}
                        onChange={(e) => setEmployeeStartDate(e.target.value)}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="employee-end-date" className="text-sm font-medium">Data Fine</Label>
                      <Input
                        id="employee-end-date"
                        type="date"
                        className="rounded-lg"
                        value={employeeEndDate}
                        onChange={(e) => setEmployeeEndDate(e.target.value)}
                      />
                    </div>
                  </>
                )}
              </div>

              {employeeDateInvalid && (
                <p className="text-sm text-destructive">
                  La data di fine deve essere maggiore o uguale alla data di inizio.
                </p>
              )}

              <div className="relative z-20 space-y-3">
                <div className="flex items-center justify-between">
                  <Label className="text-sm font-medium">Lavoratori</Label>
                  <span className="text-sm text-muted-foreground">
                    Selezionati: {selectedWorkerIds.size} / {workers.length}
                  </span>
                </div>

                <AutocompleteInput
                  items={workerItems}
                  placeholder="Cerca lavoratore per nome..."
                  emptyMessage="Nessun lavoratore trovato."
                  clearOnSelect
                  filterSelected={(item) => !selectedWorkerIds.has(item.value)}
                  onSelect={(item) => addWorker(item.value)}
                />

                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={selectAllWorkers}
                    className="rounded-lg text-xs"
                  >
                    <Check className="h-3.5 w-3.5" />
                    Seleziona Tutti
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={deselectAllWorkers}
                    className="rounded-lg text-xs"
                  >
                    Deseleziona Tutti
                  </Button>
                </div>

                {selectedWorkersList.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {selectedWorkersList.map((w) => (
                      <Badge
                        key={w.id}
                        variant="secondary"
                        className="gap-1.5 pr-1.5 py-1 rounded-lg text-sm font-normal"
                      >
                        <div className="flex h-5 w-5 items-center justify-center rounded-md bg-primary/10">
                          <User className="h-3 w-3 text-primary" />
                        </div>
                        {w.name}
                        <span className="text-xs md:text-sm text-muted-foreground ml-0.5">
                          {w.type === "freelancer" ? "Collaboratore" : "Dipendente"}
                        </span>
                        <button
                          type="button"
                          onClick={() => removeWorker(w.id)}
                          className="ml-0.5 rounded-full p-1.5 h-7 w-7 flex items-center justify-center hover:bg-destructive/20 hover:text-destructive transition-colors"
                          aria-label={`Rimuovi ${w.name}`}
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </Badge>
                    ))}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>

          {selectedWorkerIds.size > 0 && employeeLoaded && !employeeDateInvalid && (
            <Card className="shadow-md border-border/50 rounded-2xl">
              <CardHeader className="space-y-1 pb-6">
                <CardTitle className="flex items-center gap-2.5 text-xl md:text-2xl">
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10">
                    <User className="h-5 w-5 text-primary" />
                  </div>
                  Anteprima Report
                </CardTitle>
                <CardDescription>
                  {employeePeriodLabel} — {selectedWorkerIds.size} lavoratore{(selectedWorkerIds.size > 1 ? " selezionati" : " selezionato")}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-6">
                {Array.from(selectedWorkerIds).map((wid) => {
                  const worker = workers.find((w) => w.id === wid)
                  if (!worker) return null
                  const rows = workerDataMap.get(wid) ?? []
                  const total = rows.reduce((s, r) => s + r.durationHours, 0)

                  return (
                    <div key={wid} className="space-y-2">
                      <div className="flex items-center gap-2">
                        <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/10">
                          <User className="h-3.5 w-3.5 text-primary" />
                        </div>
                        <div>
                          <p className="text-sm font-semibold">{worker.name}</p>
                          <p className="text-xs md:text-sm text-muted-foreground">
                            {worker.type === "freelancer" ? "Collaboratore" : "Dipendente"}
                          </p>
                        </div>
                      </div>

                      {rows.length === 0 ? (
                        <p className="text-sm text-muted-foreground pl-9">
                          Nessuna registrazione trovata per il periodo selezionato.
                        </p>
                      ) : (
                        <>
                          <div className="overflow-x-auto rounded-lg border border-border/50 ml-9">
                            <Table>
                              <TableHeader>
                                <TableRow className="bg-muted/30 hover:bg-muted/30">
                                  <TableHead className="font-semibold text-xs md:text-sm md:font-medium">Data</TableHead>
                                  <TableHead className="font-semibold text-xs md:text-sm md:font-medium">Cliente</TableHead>
                                  <TableHead className="font-semibold text-xs md:text-sm md:font-medium">Orario</TableHead>
                                  <TableHead className="font-semibold text-xs md:text-sm md:font-medium">Durata (ore)</TableHead>
                                  <TableHead className="hidden md:table-cell font-semibold text-xs md:text-sm md:font-medium">Note</TableHead>
                                </TableRow>
                              </TableHeader>
                              <TableBody>
                                {rows.map((row, i) => (
                                  <TableRow key={i} className={i % 2 === 1 ? "bg-muted/20" : ""}>
                                    <TableCell className="text-xs md:text-sm whitespace-nowrap">{row.date}</TableCell>
                                    <TableCell className="text-xs md:text-sm font-medium">{row.clientName}</TableCell>
                                    <TableCell className="text-xs md:text-sm whitespace-nowrap">
                                      {row.startTime} - {row.endTime}
                                    </TableCell>
                                    <TableCell className="text-xs md:text-sm font-medium">{row.durationHours.toFixed(2)}</TableCell>
                                    <TableCell className="hidden md:table-cell text-xs md:text-sm max-w-[150px] truncate cursor-help" title={row.observation || undefined}>
                                      {row.observation || <span className="text-muted-foreground">—</span>}
                                    </TableCell>
                                  </TableRow>
                                ))}
                              </TableBody>
                            </Table>
                          </div>
                          <p className="text-xs md:text-sm font-semibold text-right ml-9">
                            Totale: <span className="text-primary">{total.toFixed(2)} ore</span>
                          </p>
                        </>
                      )}
                    </div>
                  )
                })}

                <div className="flex flex-col gap-4 rounded-xl bg-muted/30 p-4 sm:flex-row sm:items-center sm:justify-between border border-border/50">
                  <div className="space-y-1">
                    <p className="text-sm md:text-base font-semibold">
                      Totale Generale:{" "}
                      <span className="text-primary">
                        {totalAllWorkers.toFixed(2)} ore
                      </span>
                    </p>
                    <p className="text-xs md:text-sm text-muted-foreground">
                      {workersData.length} report generati
                    </p>
                  </div>
                  <PDFDownloadLink
                    document={
                      <EmployeeReportPDF
                        workersData={workersData}
                        periodLabel={employeePeriodLabel}
                      />
                    }
                    fileName={generateReportFileName(
                      "employee",
                      employeeMonth,
                      selectedWorkersList.map((w) => w.name)
                    )}
                  >
                    {({ loading }) => (
                      <Button disabled={loading} className="rounded-xl shadow-sm">
                        <Download className="h-4 w-4" />
                        {loading ? "Generazione PDF..." : "Scarica Tutti i Report (PDF)"}
                      </Button>
                    )}
                  </PDFDownloadLink>
                </div>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* Client tab */}
        <TabsContent value="client" className="space-y-4">
          <Card className="shadow-md border-border/50 rounded-2xl overflow-visible">
            <CardHeader className="space-y-1 pb-6">
              <CardTitle className="flex items-center gap-2.5 text-xl md:text-2xl">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10">
                  <Building2 className="h-5 w-5 text-primary" />
                </div>
                Filtri Report Clienti
              </CardTitle>
              <CardDescription>
                Seleziona tipo di periodo e clienti per generare il report
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label className="text-sm font-medium">Tipo Periodo</Label>
                <div className="flex flex-wrap gap-2">
                  {(
                    ["mensile", "giornaliero", "personalizzato"] as PeriodType[]
                  ).map((type) => (
                    <Button
                      key={type}
                      type="button"
                      variant={clientPeriodType === type ? "secondary" : "outline"}
                      size="sm"
                      onClick={() => setClientPeriodType(type)}
                      className="rounded-lg"
                    >
                      {type === "mensile" ? "Mensile" : type === "giornaliero" ? "Giornaliero" : "Personalizzato"}
                    </Button>
                  ))}
                </div>
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                {clientPeriodType === "mensile" && (
                  <div className="space-y-2">
                    <Label htmlFor="client-month" className="text-sm font-medium">Mese/Anno</Label>
                    <Input
                      id="client-month"
                      type="month"
                      className="rounded-lg"
                      value={`${parseMonthLabel(clientMonth).year}-${String(parseMonthLabel(clientMonth).month + 1).padStart(2, "0")}`}
                      onChange={(e) => {
                        const [year, month] = e.target.value.split("-")
                        setClientMonth(`${MONTHS_IT[Number(month) - 1]} ${year}`)
                      }}
                    />
                  </div>
                )}

                <div className="flex flex-col gap-3 mt-2 md:pt-6 md:mt-0">
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="hide-times"
                    className="h-4 w-4 rounded border-input text-primary focus:ring-primary"
                    checked={hideTimes}
                    onChange={(e) => setHideTimes(e.target.checked)}
                  />
                  <Label
                    className="text-sm cursor-pointer"
                    htmlFor="hide-times"
                  >
                    Nascondi orari (mostra solo ore totali)
                  </Label>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="hide-amounts"
                    className="h-4 w-4 rounded border-input text-primary focus:ring-primary"
                    checked={hideAmounts}
                    onChange={(e) => setHideAmounts(e.target.checked)}
                  />
                  <Label
                    className="text-sm cursor-pointer"
                    htmlFor="hide-amounts"
                  >
                    Nascondi importi (mostra solo ore)
                  </Label>
                </div>
                </div>

                {clientPeriodType === "giornaliero" && (
                  <div className="space-y-2">
                    <Label htmlFor="client-date" className="text-sm font-medium">Data</Label>
                    <Input
                      id="client-date"
                      type="date"
                      className="rounded-lg"
                      value={clientDate}
                      onChange={(e) => setClientDate(e.target.value)}
                    />
                  </div>
                )}

                {clientPeriodType === "personalizzato" && (
                  <>
                    <div className="space-y-2">
                      <Label htmlFor="client-start-date" className="text-sm font-medium">Data Inizio</Label>
                      <Input
                        id="client-start-date"
                        type="date"
                        className="rounded-lg"
                        value={clientStartDate}
                        onChange={(e) => setClientStartDate(e.target.value)}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="client-end-date" className="text-sm font-medium">Data Fine</Label>
                      <Input
                        id="client-end-date"
                        type="date"
                        className="rounded-lg"
                        value={clientEndDate}
                        onChange={(e) => setClientEndDate(e.target.value)}
                      />
                    </div>
                  </>
                )}
              </div>

              {clientDateInvalid && (
                <p className="text-sm text-destructive">
                  La data di fine deve essere maggiore o uguale alla data di inizio.
                </p>
              )}

              <div className="relative z-20 space-y-3">
                <div className="flex items-center justify-between">
                  <Label className="text-sm font-medium">Clienti</Label>
                  <span className="text-sm text-muted-foreground">
                    Selezionati: {selectedClientIds.size} / {clients.length}
                  </span>
                </div>

                <AutocompleteInput
                  items={clientItems}
                  placeholder="Cerca cliente per nome..."
                  emptyMessage="Nessun cliente trovato."
                  clearOnSelect
                  filterSelected={(item) => !selectedClientIds.has(item.value)}
                  onSelect={(item) => addClient(item.value)}
                />

                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={selectAllClients}
                    className="rounded-lg text-xs"
                  >
                    <Check className="h-3.5 w-3.5" />
                    Seleziona Tutti
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={deselectAllClients}
                    className="rounded-lg text-xs"
                  >
                    Deseleziona Tutti
                  </Button>
                </div>

                {selectedClientsList.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {selectedClientsList.map((c) => (
                      <Badge
                        key={c.id}
                        variant="secondary"
                        className="gap-1.5 pr-1.5 py-1 rounded-lg text-sm font-normal"
                      >
                        <div className="flex h-5 w-5 items-center justify-center rounded-md bg-primary/10">
                          <Building2 className="h-3 w-3 text-primary" />
                        </div>
                        {c.name}
                        <button
                          type="button"
                          onClick={() => removeClient(c.id)}
                          className="ml-0.5 rounded-full p-1.5 h-7 w-7 flex items-center justify-center hover:bg-destructive/20 hover:text-destructive transition-colors"
                          aria-label={`Rimuovi ${c.name}`}
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </Badge>
                    ))}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>

          {selectedClientIds.size > 0 && clientLoaded && !clientDateInvalid && (
            <Card className="shadow-md border-border/50 rounded-2xl">
              <CardHeader className="space-y-1 pb-6">
                <CardTitle className="flex items-center gap-2.5 text-xl md:text-2xl">
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10">
                    <Building2 className="h-5 w-5 text-primary" />
                  </div>
                  Anteprima Report
                </CardTitle>
                <CardDescription>
                  {clientPeriodLabel} — {selectedClientIds.size} cliente{(selectedClientIds.size > 1 ? " selezionati" : " selezionato")}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-6">
                {Array.from(selectedClientIds).map((cid) => {
                  const client = clients.find((c) => c.id === cid)
                  if (!client) return null
                  const rows = displayClientDataMap.get(cid) ?? []
                  const total = rows.reduce((s, r) => s + r.durationHours, 0)
                  const rate = Number(client.hourly_rate ?? 0)
                  const eur = (v: number) => `${v.toFixed(2).replace(".", ",")} €`

                  const extraCosts = clientExtraCostsMap.get(cid) ?? []
                  const totalExtraCosts = extraCosts.reduce(
                    (sum, cost) => sum + cost.amount,
                    0
                  )

                  return (
                    <div key={cid} className="space-y-2">
                      <div className="flex items-center gap-2">
                        <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/10">
                          <Building2 className="h-3.5 w-3.5 text-primary" />
                        </div>
                        <div>
                          <p className="text-sm font-semibold">{client.name}</p>
                        </div>
                      </div>

                      {rows.length === 0 ? (
                        <p className="text-sm text-muted-foreground pl-9">
                          Nessuna registrazione trovata per il periodo selezionato.
                        </p>
                      ) : (
                        <>
                          <div className="overflow-x-auto rounded-xl border border-border/50 ml-9">
                            <Table>
                              <TableHeader>
                                <TableRow className="bg-muted/50 hover:bg-muted/50">
                                  <TableHead className="font-semibold text-xs md:text-sm md:font-medium">Data</TableHead>
                                  <TableHead className="font-semibold text-xs md:text-sm md:font-medium">Partecipanti</TableHead>
                                  <TableHead className="font-semibold text-xs md:text-sm md:font-medium">
                                    {hideTimes ? "Durata (ore)" : "Orario / Durata"}
                                  </TableHead>
                                  <TableHead className="hidden md:table-cell font-semibold text-xs md:text-sm md:font-medium">Note</TableHead>
                                  {isAdmin && <TableHead className="w-[50px] text-right font-semibold text-xs md:text-sm md:font-medium">Azioni</TableHead>}
                                </TableRow>
                              </TableHeader>
                              <TableBody>
                                {groupRowsByDate(rows).map((group, gi) => (
                                  <Fragment key={`${group.date}-${gi}`}>
                                    {group.items.map(({ row, index: i }, ri) => (
                                      <TableRow key={i} className={gi % 2 === 1 ? "bg-muted/20" : ""}>
                                        <TableCell className="text-xs md:text-sm whitespace-nowrap">{ri === 0 ? row.date : ""}</TableCell>
                                        <TableCell>
                                          <div className="flex flex-wrap gap-1.5">
                                            {row.participants.map((p, j) => (
                                              <Badge key={j} variant="secondary" className="rounded-lg text-xs md:text-sm font-normal">
                                                {p}
                                              </Badge>
                                            ))}
                                          </div>
                                        </TableCell>
                                        <TableCell className="text-xs md:text-sm whitespace-nowrap">
                                          {hideTimes ? (
                                            <span className="font-medium">
                                              {row.durationHours.toFixed(2)} ore
                                            </span>
                                          ) : (
                                            <>
                                              {row.startTime} - {row.endTime} (
                                              <span className="font-medium">
                                                {row.durationHours.toFixed(2)} ore
                                              </span>)
                                            </>
                                          )}
                                        </TableCell>
                                        <TableCell className="hidden md:table-cell text-xs md:text-sm max-w-[150px] truncate cursor-help" title={row.observation || undefined}>
                                          {row.observation || <span className="text-muted-foreground">—</span>}
                                        </TableCell>
                                        {isAdmin && (
                                          <TableCell className="text-right">
                                            <Button
                                              variant="ghost"
                                              size="icon"
                                              onClick={() => openEditDialog(cid, i)}
                                              aria-label="Modifica per PDF"
                                              className="rounded-lg"
                                            >
                                              <Pencil className="h-3.5 w-3.5" />
                                            </Button>
                                          </TableCell>
                                        )}
                                      </TableRow>
                                    ))}
                                    {group.items.length > 1 && (
                                      <TableRow className="bg-muted/40 hover:bg-muted/40">
                                        <TableCell colSpan={2} className="text-right text-xs md:text-sm font-semibold text-muted-foreground">
                                          Subtotale {group.date}
                                        </TableCell>
                                        <TableCell className="text-xs md:text-sm font-semibold whitespace-nowrap">
                                          {group.totalHours.toFixed(2)} ore
                                        </TableCell>
                                        <TableCell colSpan={isAdmin ? 2 : 1} />
                                      </TableRow>
                                    )}
                                  </Fragment>
                                ))}
                              </TableBody>
                            </Table>
                          </div>
                          <p className="text-xs md:text-sm font-semibold text-right ml-9">
                            Totale: <span className="text-primary">{total.toFixed(2)} ore</span>
                            {!hideAmounts && (
                              <>
                                {" · "}
                                <span className="text-primary">{eur(total * rate)}</span>
                              </>
                            )}
                          </p>
                        </>
                      )}

                      {/* Costi Extra per cliente */}
                      {extraCosts.length > 0 && (
                        <div className="ml-9 space-y-2 mt-4">
                          <p className="text-xs md:text-sm font-semibold text-amber-700 dark:text-amber-600 dark:text-amber-400">
                            Costi Extra / Materiali
                          </p>
                          <div className="overflow-x-auto rounded-lg border border-amber-200 dark:border-amber-800/40 bg-amber-50 dark:bg-amber-950/20">
                            <Table>
                              <TableHeader>
                                <TableRow className="bg-amber-100/50 dark:bg-amber-900/30 hover:bg-amber-100/50 dark:hover:bg-amber-900/30">
                                  <TableHead className="font-semibold text-xs md:text-sm md:font-medium">Data</TableHead>
                                  <TableHead className="font-semibold text-xs md:text-sm md:font-medium">Descrizione</TableHead>
                                  <TableHead className="font-semibold text-xs md:text-sm md:font-medium text-right">Importo (€)</TableHead>
                                </TableRow>
                              </TableHeader>
                              <TableBody>
                                {extraCosts.map((cost, i) => (
                                  <TableRow key={`extra-${i}`} className={i % 2 === 1 ? "bg-muted/20" : ""}>
                                    <TableCell className="text-xs md:text-sm whitespace-nowrap">{cost.date}</TableCell>
                                    <TableCell className="text-xs md:text-sm">{cost.description}</TableCell>
                                    <TableCell className="text-xs md:text-sm font-semibold text-right">
                                      {cost.amount.toFixed(2).replace(".", ",")} €
                                    </TableCell>
                                  </TableRow>
                                ))}
                              </TableBody>
                            </Table>
                          </div>
                          <p className="text-xs md:text-sm font-semibold text-right">
                            Totale Costi Extra:{" "}
                            <span className="text-amber-700 dark:text-amber-600 dark:text-amber-400">
                              {totalExtraCosts.toFixed(2).replace(".", ",")} €
                            </span>
                          </p>
                        </div>
                      )}
                    </div>
                  )
                })}

                <div className="flex flex-col gap-4 rounded-xl bg-muted/30 p-4 sm:flex-row sm:items-center sm:justify-between border border-border/50">
                  <div className="space-y-1">
                    <p className="text-sm md:text-base font-semibold">
                      Totale Generale:{" "}
                      <span className="text-primary">
                        {totalAllClients.toFixed(2)} ore
                      </span>
                      {!hideAmounts && (
                        <>
                          {" · "}
                          <span className="text-primary">
                            {totalAllClientsAmount.toFixed(2).replace(".", ",")} €
                          </span>
                        </>
                      )}
                    </p>
                    <p className="text-xs md:text-sm text-muted-foreground">
                      {clientsData.length} report generati
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {editableClientDataMap && isAdmin && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={handleResetOriginal}
                        className="rounded-lg"
                      >
                        <RotateCcw className="h-4 w-4" />
                        Ripristina dati originali
                      </Button>
                    )}
                    <PDFDownloadLink
                      document={
                        <ClientReportPDF
                          clientsData={clientsData}
                          periodLabel={clientPeriodLabel}
                          hideTimes={hideTimes}
                          hideAmounts={hideAmounts}
                        />
                      }
                      fileName={generateReportFileName(
                        "client",
                        clientMonth,
                        selectedClientsList.map((c) => c.name)
                      )}
                    >
                      {({ loading }) => (
                        <Button disabled={loading} className="rounded-xl shadow-sm">
                          <Download className="h-4 w-4" />
                          {loading ? "Generazione PDF..." : "Scarica Tutti i Report (PDF)"}
                        </Button>
                      )}
                    </PDFDownloadLink>
                  </div>
                </div>
              </CardContent>
            </Card>
          )}

          {/* Dialog di modifica temporanea per Admin */}
          <Dialog open={editDialogOpen} onOpenChange={setEditDialogOpen}>
            <DialogContent className="w-[95vw] max-w-lg sm:max-w-md">
              <DialogHeader>
                <DialogTitle>Modifica per PDF</DialogTitle>
                <DialogDescription>
                  Le modifiche sono temporanee e non verranno salvate nel database.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label htmlFor="edit-start-time" className="text-sm font-medium">Ora Inizio</Label>
                    <Input
                      id="edit-start-time"
                      type="time"
                      value={editForm.startTime}
                      onChange={(e) => setEditForm((prev) => ({ ...prev, startTime: e.target.value }))}
                      className="rounded-lg h-12 text-base"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="edit-end-time" className="text-sm font-medium">Ora Fine</Label>
                    <Input
                      id="edit-end-time"
                      type="time"
                      value={editForm.endTime}
                      onChange={(e) => setEditForm((prev) => ({ ...prev, endTime: e.target.value }))}
                      className="rounded-lg h-12 text-base"
                    />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-duration" className="text-sm font-medium">Ore Totali della riga</Label>
                  <Input
                    id="edit-duration"
                    type="number"
                    step="0.01"
                    min={0}
                    value={editForm.durationHours}
                    onChange={(e) => setEditForm((prev) => ({ ...prev, durationHours: Number(e.target.value) }))}
                    className="rounded-lg h-12"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-observation" className="text-sm font-medium">Note / Ubicazione</Label>
                  <Textarea
                    id="edit-observation"
                    value={editForm.observation ?? ""}
                    onChange={(e) => setEditForm((prev) => ({ ...prev, observation: e.target.value }))}
                    placeholder="Es. Pod 8. Casa 4..."
                    className="min-h-[110px] w-full rounded-lg text-sm md:text-base p-2.5 resize-y focus-visible:ring-2"
                  />
                </div>
              </div>
              <DialogFooter className="flex-col-reverse sm:flex-row sm:justify-end gap-2">
                <Button
                  variant="outline"
                  onClick={() => setEditDialogOpen(false)}
                  className="rounded-lg w-full sm:w-auto min-h-[44px]"
                >
                  Annulla
                </Button>
                <Button
                  onClick={handleSaveEdit}
                  className="rounded-lg w-full sm:w-auto min-h-[44px]"
                >
                  Salva Modifiche
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </TabsContent>
      </Tabs>
    </div>
  )
}