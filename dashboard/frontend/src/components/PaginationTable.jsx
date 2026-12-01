import { useEffect } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export default function PaginationTable({
  items = [],
  page = 1,
  pageSize = 10,
  onPageChange,
  onPageSizeChange,
  children,
  alwaysShow = true,
}) {
  const total = items.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));

  useEffect(() => {
    if (page > pageCount && pageCount > 0) {
      onPageChange(pageCount);
    }
  }, [page, pageCount, onPageChange]);

  const visibleItems = items.slice((page - 1) * pageSize, page * pageSize);

  // Thuật toán hiển thị các nút số trang (1, 2, 3, 4...)
  const getPageItems = () => {
    if (pageCount <= 7) {
      return Array.from({ length: pageCount }, (_, index) => index + 1);
    }
    if (page <= 4) {
      return [1, 2, 3, 4, 5, '...', pageCount];
    }
    if (page >= pageCount - 3) {
      return [1, '...', pageCount - 4, pageCount - 3, pageCount - 2, pageCount - 1, pageCount];
    }
    return [1, '...', page - 1, page, page + 1, '...', pageCount];
  };

  const pageItems = getPageItems();

  return (
    <>
      {children(visibleItems)}
      {(alwaysShow || total > pageSize) && total > 0 && (
        <div className="pagination-bar">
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
              <strong>Trang {page} / {pageCount}</strong>
              <span>{(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} / {total} bản ghi</span>
            </div>
            <button
              type="button"
              className="mobile-pager-btn"
              aria-label="Trang sau"
              disabled={page >= pageCount}
              onClick={() => onPageChange(page + 1)}
            >
              <ChevronRight size={18} />
            </button>
          </div>
          <label className="page-size-control">
            <span>Hiển thị</span>
            <select
              value={pageSize}
              onChange={(event) => {
                onPageSizeChange(Number(event.target.value));
                onPageChange(1);
              }}
              aria-label="Số bản ghi mỗi trang"
            >
              {[5, 10, 20, 50].map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
            <span>mỗi trang</span>
          </label>

          <div className="pagination" aria-label="Phân trang">
            <button
              type="button"
              className="pagination-arrow"
              aria-label="Trang trước"
              disabled={page <= 1}
              onClick={() => onPageChange(page - 1)}
            >
              <ChevronLeft size={16} />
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
                  className={pageItem === page ? 'pagination-current' : ''}
                  aria-current={pageItem === page ? 'page' : undefined}
                  onClick={() => onPageChange(pageItem)}
                >
                  {pageItem}
                </button>
              );
            })}

            <button
              type="button"
              className="pagination-arrow"
              aria-label="Trang sau"
              disabled={page >= pageCount}
              onClick={() => onPageChange(page + 1)}
            >
              <ChevronRight size={16} />
            </button>
          </div>

          <span className="pagination-summary">
            Hiển thị <strong>{(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)}</strong> / <strong>{total}</strong> bản ghi
          </span>
        </div>
      )}
    </>
  );
}
