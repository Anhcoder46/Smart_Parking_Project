import { ChevronLeft, ChevronRight } from 'lucide-react';

const numberFormat = new Intl.NumberFormat('vi-VN');

function buildPageNumbers(page, totalPages) {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, index) => index + 1);
  }
  if (page <= 4) {
    return [1, 2, 3, 4, 5, '...', totalPages];
  }
  if (page >= totalPages - 3) {
    return [1, '...', totalPages - 4, totalPages - 3, totalPages - 2, totalPages - 1, totalPages];
  }
  return [1, '...', page - 1, page, page + 1, '...', totalPages];
}

export default function PaginationBar({
  page,
  limit,
  total,
  totalPages,
  onPageChange,
  onLimitChange,
}) {
  if (!total) return null;

  const safeTotalPages = Math.max(1, totalPages || 1);
  const start = (page - 1) * limit + 1;
  const end = Math.min(page * limit, total);
  const pageItems = buildPageNumbers(page, safeTotalPages);

  return (
    <footer className="pagination-bar" aria-label="Phân trang nhật ký hoạt động">
      <div className="mobile-pager">
        <button
          type="button"
          className="mobile-pager-btn"
          aria-label="Trang trước"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
        >
          <ChevronLeft size={18} />
        </button>
        <div className="mobile-pager-info">
          <strong>Trang {page} / {safeTotalPages}</strong>
          <span>{numberFormat.format(start)}–{numberFormat.format(end)} / {numberFormat.format(total)} bản ghi</span>
        </div>
        <button
          type="button"
          className="mobile-pager-btn"
          aria-label="Trang sau"
          disabled={page >= safeTotalPages}
          onClick={() => onPageChange(page + 1)}
        >
          <ChevronRight size={18} />
        </button>
      </div>

      <div className="activity-pagination-left">
        <span className="pagination-summary tabular-nums">
          Hiển thị <strong>{numberFormat.format(start)}–{numberFormat.format(end)}</strong> trên tổng{' '}
          <strong>{numberFormat.format(total)}</strong> lượt
        </span>

        <label className="page-size-control">
          <span>Số dòng</span>
          <select
            value={limit}
            onChange={(event) => onLimitChange(Number(event.target.value))}
            aria-label="Số dòng mỗi trang"
            className="tabular-nums"
          >
            {[10, 20, 50].map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="pagination" role="navigation" aria-label="Điều hướng trang">
        <button
          type="button"
          className="pagination-nav-btn"
          aria-label="Trang trước"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
        >
          <ChevronLeft size={15} />
          <span>Trang trước</span>
        </button>

        {pageItems.map((pageItem, index) => {
          if (pageItem === '...') {
            return (
              <span key={`ellipsis-${index}`} className="pagination-ellipsis">
                …
              </span>
            );
          }

          return (
            <button
              key={pageItem}
              type="button"
              className={`tabular-nums ${pageItem === page ? 'pagination-current' : ''}`}
              aria-current={pageItem === page ? 'page' : undefined}
              onClick={() => onPageChange(pageItem)}
            >
              {pageItem}
            </button>
          );
        })}

        <button
          type="button"
          className="pagination-nav-btn"
          aria-label="Trang sau"
          disabled={page >= safeTotalPages}
          onClick={() => onPageChange(page + 1)}
        >
          <span>Trang sau</span>
          <ChevronRight size={15} />
        </button>
      </div>
    </footer>
  );
}
