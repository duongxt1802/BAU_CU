export function ChartEmpty({ message }: { message: string }) {
  return <div className="chart-empty">{message}</div>;
}

export function ChartSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="chart-skeleton" aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => (
        <div className="chart-skeleton-row" key={index}>
          <span />
          <i />
        </div>
      ))}
    </div>
  );
}

export function DashboardSkeleton() {
  return (
    <div className="election-stats-dashboard" aria-busy="true" aria-label="Đang tải biểu đồ thống kê">
      <div className="chart-skeleton-kpis">
        {Array.from({ length: 4 }, (_, index) => <div className="chart-skeleton-card" key={index} />)}
      </div>
      <ChartSkeleton rows={5} />
    </div>
  );
}
