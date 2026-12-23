export type OfficeArtifact = {
  kind?: OfficeArtifactKind
  body: string
  memory: string
  slides: OfficeSlide[]
  title: string
  filename: string
}

export type OfficeSlideAudio = {
  mime: string
  dataBase64: string
  name?: string
  startFloor?: number
  padding?: number
  subtitles?: Array<{ startMs: number; endMs: number; text: string }>
}

export type OfficeSlideMotion = {
  transition?: {
    effect?: "fade" | "wipe" | "push"
    duration?: number
  }
  animation?: {
    effect?: "fade" | "wipe" | "fly" | "zoom"
    duration?: number
    stagger?: number
  }
}

export type OfficeSlideShapeOverride = {
  id: number
  x?: number
  y?: number
  cx?: number
  cy?: number
}

export type OfficeSlideChartType =
  | "bar"
  | "line"
  | "area"
  | "radar"
  | "scatter"
  | "bubble"
  | "donut"
  | "waterfall"
  | "combo"

export type OfficeSlideChartOptions = {
  title?: string
  xAxisTitle?: string
  yAxisTitle?: string
  xlsxSheet?: string
  showDataLabels?: boolean
  showLegend?: boolean
  legendPosition?: "bottom" | "right" | "top" | "left"
  showPercent?: boolean
  showGridlines?: boolean
  sortData?: "none" | "asc" | "desc"
  colors?: string[]
}

export type OfficeSlide = {
  index: number
  title: string
  content: string
  layout?:
    | "cards"
    | "comparison"
    | "timeline"
    | "highlight"
    | "split"
    | "chart"
    | "architecture"
    | "process"
    | "matrix"
    | "funnel"
    | "pyramid"
    | "cycle"
    | "framework"
    | "infographic"
    | "map"
    | "scene"
    | "gantt"
    | "donut"
    | "waterfall"
    | "heatmap"
    | "radar"
    | "venn"
    | "fishbone"
    | "journey"
    | "kpi"
    | "gauge"
    | "roadmap"
    | "mindmap"
    | "pillars"
    | "table"
    | "schedule"
    | "orgtree"
    | "hbar"
    | "line"
    | "pareto"
    | "bubble"
    | "sankey"
    | "treemap"
    | "financial"
    | "team"
  visual?: string
  notes?: string
  audio?: OfficeSlideAudio
  motion?: OfficeSlideMotion
  shapeOverrides?: OfficeSlideShapeOverride[]
  assets?: string[]
  chartType?: OfficeSlideChartType
  chartOptions?: OfficeSlideChartOptions
}

export type OfficeArtifactKind =
  | "document"
  | "ppt"
  | "data"
  | "design"
  | "web"
  | "knowledge"
  | "meeting"
  | "task"
  | "communication"
