import {
  Document,
  Page,
  Text,
  View,
  StyleSheet,
} from "@react-pdf/renderer"

export type ExtraCostRow = {
  date: string
  description: string
  amount: number
}

export type ClientReportRow = {
  date: string
  participants: string[]
  startTime: string
  endTime: string
  durationHours: number
  observation: string | null
}

export type ClientReportData = {
  clientName: string
  periodLabel: string
  rows: ClientReportRow[]
  extraCosts: ExtraCostRow[]
  // Client hourly rate (€/h). Row amount = durationHours (man-hours) × hourlyRate.
  hourlyRate: number
}

export type ClientDayGroup = {
  date: string
  items: Array<{ row: ClientReportRow; index: number }>
  totalHours: number
}

// Groups consecutive rows sharing the same date (rows arrive sorted by date).
// `index` is the row's position in the original array (needed for editing).
export function groupRowsByDate(rows: ClientReportRow[]): ClientDayGroup[] {
  const groups: ClientDayGroup[] = []
  rows.forEach((row, index) => {
    const last = groups[groups.length - 1]
    if (last && last.date === row.date) {
      last.items.push({ row, index })
      last.totalHours += row.durationHours
    } else {
      groups.push({ date: row.date, items: [{ row, index }], totalHours: row.durationHours })
    }
  })
  return groups
}

type ClientReportPDFProps = {
  clientsData: ClientReportData[]
  periodLabel: string
  hideTimes?: boolean
  hideAmounts?: boolean
}

const styles = StyleSheet.create({
  page: {
    padding: 40,
    fontSize: 10,
  },
  header: {
    marginBottom: 20,
  },
  title: {
    fontSize: 16,
    fontWeight: "bold",
    textAlign: "center",
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 12,
    textAlign: "center",
    marginBottom: 4,
  },
  meta: {
    fontSize: 10,
    textAlign: "center",
    color: "#555",
    marginBottom: 16,
  },
  tableHeader: {
    flexDirection: "row",
    borderBottomWidth: 1,
    borderBottomColor: "#000",
    paddingVertical: 4,
    fontSize: 9,
    fontWeight: "bold",
  },
  tableRow: {
    flexDirection: "row",
    borderBottomWidth: 0.5,
    borderBottomColor: "#ccc",
    paddingVertical: 4,
    fontSize: 9,
  },
  subtotalRow: {
    flexDirection: "row",
    borderBottomWidth: 0.5,
    borderBottomColor: "#ccc",
    paddingVertical: 3,
    fontSize: 9,
    fontWeight: "bold",
    backgroundColor: "#f3f4f6",
  },
  colDate: { width: "12%" },
  colParticipants: { width: "30%" },
  colTime: { width: "22%" },
  colNote: { width: "36%" },
  extraCostHeader: {
    flexDirection: "row",
    borderBottomWidth: 1,
    borderBottomColor: "#000",
    paddingVertical: 4,
    fontSize: 9,
    fontWeight: "bold",
    backgroundColor: "#fef3c7",
  },
  extraCostRow: {
    flexDirection: "row",
    borderBottomWidth: 0.5,
    borderBottomColor: "#ccc",
    paddingVertical: 4,
    fontSize: 9,
  },
  extraCostColDate: { width: "20%" },
  extraCostColDesc: { width: "55%" },
  extraCostColAmount: { width: "25%", textAlign: "right" },
  extraCostSectionTitle: {
    fontSize: 11,
    fontWeight: "bold",
    marginTop: 20,
    marginBottom: 8,
  },
  footer: {
    marginTop: 24,
    fontSize: 12,
    fontWeight: "bold",
    textAlign: "right",
  },
  emptyState: {
    marginTop: 40,
    fontSize: 12,
    textAlign: "center",
    color: "#888",
  },
})

function formatDuration(totalDecimal: number): string {
  let hours = Math.floor(totalDecimal)
  let minutes = Math.round((totalDecimal - hours) * 60)

  // Ajustar si los minutos llegan a 60
  if (minutes === 60) {
    hours += 1
    minutes = 0
  }

  const decimalFormatted = totalDecimal.toFixed(2).replace(".", ",")
  const clockFormatted = minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`

  return `${decimalFormatted} ore (${clockFormatted})`
}

function formatEuro(value: number): string {
  return new Intl.NumberFormat("it-IT", {
    style: "currency",
    currency: "EUR",
  }).format(value)
}

function ClientPage({
  data,
  hideTimes,
  hideAmounts,
}: {
  data: ClientReportData
  hideTimes: boolean
  hideAmounts: boolean
}) {
  const w = { date: "12%", participants: "30%", time: "22%", note: "36%" }
  const labelWidth = `${parseFloat(w.date) + parseFloat(w.participants)}%`
  const rate = data.hourlyRate || 0
  const totalHours = data.rows.reduce(
    (sum, row) => sum + row.durationHours,
    0
  )
  const totalServiceAmount = totalHours * rate
  const totalExtraCosts = data.extraCosts.reduce(
    (sum, cost) => sum + cost.amount,
    0
  )

  return (
    <Page size="A4" style={styles.page}>
      <View style={styles.header}>
        <Text style={styles.title}>Rapporto Mensile Cliente</Text>
        <Text style={styles.subtitle}>Cliente: {data.clientName}</Text>
        <Text style={styles.meta}>{data.periodLabel}</Text>
      </View>

      {data.rows.length === 0 && data.extraCosts.length === 0 ? (
        <Text style={styles.emptyState}>
          Nessuna registrazione trovata per il periodo selezionato.
        </Text>
      ) : (
        <>
          {data.rows.length > 0 && (
            <>
              <View style={styles.tableHeader}>
                <Text style={{ width: w.date }}>Data</Text>
                <Text style={{ width: w.participants }}>Partecipanti</Text>
                <Text style={{ width: w.time }}>
                  {hideTimes ? "Durata (ore)" : "Orario / Durata"}
                </Text>
                <Text style={{ width: w.note }}>Note / Ubicazione</Text>
              </View>

              {groupRowsByDate(data.rows).map((group) => (
                <View key={`day-${group.date}`} wrap={false}>
                  {group.items.map(({ row, index }, i) => (
                    <View key={`row-${index}`} style={styles.tableRow}>
                      <Text style={{ width: w.date }}>{i === 0 ? row.date : ""}</Text>
                      <Text style={{ width: w.participants }}>
                        {row.participants.join(", ")}
                      </Text>
                      <Text style={{ width: w.time }}>
                        {hideTimes
                          ? row.durationHours.toFixed(2)
                          : `${row.startTime} - ${row.endTime} (${row.durationHours.toFixed(2)} ore)`}
                      </Text>
                      <Text style={{ width: w.note }}>{row.observation || "-"}</Text>
                    </View>
                  ))}
                  {group.items.length > 1 && (
                    <View style={styles.subtotalRow}>
                      <Text style={{ width: labelWidth, textAlign: "right", paddingRight: 8 }}>
                        Subtotale {group.date}
                      </Text>
                      <Text style={{ width: w.time }}>
                        {group.totalHours.toFixed(2)} ore
                      </Text>
                      <Text style={{ width: w.note }}></Text>
                    </View>
                  )}
                </View>
              ))}

              <Text style={styles.footer}>
                Totale Ore Servizio nel Periodo: {formatDuration(totalHours)}
              </Text>
              {!hideAmounts && (
                <Text style={[styles.footer, { marginTop: 6 }]}>
                  Totale Importo Servizio: {formatEuro(totalServiceAmount)}
                </Text>
              )}
            </>
          )}

          {data.extraCosts.length > 0 && (
            <>
              <Text style={styles.extraCostSectionTitle}>
                Costi Extra / Materiali
              </Text>
              <View style={styles.extraCostHeader}>
                <Text style={styles.extraCostColDate}>Data</Text>
                <Text style={styles.extraCostColDesc}>Descrizione</Text>
                <Text style={styles.extraCostColAmount}>Importo (€)</Text>
              </View>

              {data.extraCosts.map((cost, index) => (
                <View key={`extra-${index}`} style={styles.extraCostRow}>
                  <Text style={styles.extraCostColDate}>{cost.date}</Text>
                  <Text style={styles.extraCostColDesc}>{cost.description}</Text>
                  <Text style={styles.extraCostColAmount}>
                    {formatEuro(cost.amount)}
                  </Text>
                </View>
              ))}

              <Text style={styles.footer}>
                Totale Costi Extra: {formatEuro(totalExtraCosts)}
              </Text>
              {!hideAmounts && data.rows.length > 0 && (
                <Text style={[styles.footer, { marginTop: 6 }]}>
                  Totale Complessivo: {formatEuro(totalServiceAmount + totalExtraCosts)}
                </Text>
              )}
            </>
          )}
        </>
      )}
    </Page>
  )
}

export function ClientReportPDF({
  clientsData,
  periodLabel,
  hideTimes = false,
  hideAmounts = false,
}: ClientReportPDFProps) {
  return (
    <Document>
      {clientsData.map((data, index) => (
        <ClientPage
          key={index}
          data={data}
          hideTimes={hideTimes}
          hideAmounts={hideAmounts}
        />
      ))}
    </Document>
  )
}