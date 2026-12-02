import React, { useState, useEffect, useMemo } from 'react';
import { Eye, X, Image as ImageIcon, ExternalLink, RefreshCw } from 'lucide-react';
import {
  extractGoogleDriveFileId,
  getDrivePhotoRefreshVersion,
  getGoogleDriveCandidateUrls,
  isGoogleDriveLink,
  markDrivePhotoRefreshed,
  subscribeDrivePhotoRefresh,
} from '../utils/image';

interface ClientAvatarProps {
  name?: string;
  fullName?: string;
  photoUrl?: string | null;
  size?: 'xs' | 'sm' | 'md' | 'table' | 'lg' | 'xl';
  allowPreview?: boolean;
  className?: string;
  showStatusBadge?: boolean;
}

const sizeClasses = {
  xs: 'w-7 h-10 aspect-[33/48] text-xs rounded-lg',
  sm: 'w-9 h-[52px] aspect-[33/48] text-xs rounded-lg',
  md: 'w-11 h-16 aspect-[33/48] text-sm rounded-xl',
  table: 'w-[52px] h-[76px] sm:w-14 sm:h-20 aspect-[33/48] text-base rounded-xl shadow-xs ring-2 ring-slate-100',
  lg: 'w-16 h-24 aspect-[33/48] text-xl rounded-xl ring-2 ring-slate-200',
  xl: 'w-26 h-38 sm:w-30 sm:h-44 aspect-[33/48] text-2xl rounded-2xl ring-4 ring-white shadow-md',
};

export const ClientAvatar: React.FC<ClientAvatarProps> = ({
  name,
  fullName,
  photoUrl,
  size = 'md',
  allowPreview = true,
  className = '',
}) => {
  const effectiveName = fullName || name || 'Client';
  const fileId = extractGoogleDriveFileId(photoUrl);
  const [refreshState, setRefreshState] = useState<{ version: number; force: boolean } | null>(() => {
    const stored = getDrivePhotoRefreshVersion(photoUrl);
    return stored ? { version: stored, force: false } : null;
  });
  const [isRefreshing, setIsRefreshing] = useState(false);

  const isSmallAvatar = size === 'xs' || size === 'sm' || size === 'md' || size === 'table';

  const candidates = useMemo(
    () =>
      getGoogleDriveCandidateUrls(photoUrl, {
        variant: isSmallAvatar ? 'thumb' : 'large',
        cacheBuster: refreshState?.version,
        forceRefresh: refreshState?.force,
      }),
    [photoUrl, isSmallAvatar, refreshState]
  );

  const lightboxCandidates = useMemo(
    () =>
      getGoogleDriveCandidateUrls(photoUrl, {
        variant: 'large',
        cacheBuster: refreshState?.version,
        forceRefresh: refreshState?.force,
      }),
    [photoUrl, refreshState]
  );

  const [candidateIndex, setCandidateIndex] = useState(0);
  const [allFailed, setAllFailed] = useState(false);
  const [showLightbox, setShowLightbox] = useState(false);

  useEffect(() => {
    const stored = getDrivePhotoRefreshVersion(photoUrl);
    setRefreshState(stored ? { version: stored, force: false } : null);
  }, [photoUrl]);

  useEffect(() => {
    if (!fileId) return;
    return subscribeDrivePhotoRefresh(({ fileId: updatedId, version }) => {
      if (updatedId === fileId) {
        setAllFailed(false);
        setCandidateIndex(0);
        setRefreshState((prev) =>
          prev?.version === version ? prev : { version, force: false }
        );
      }
    });
  }, [fileId]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && showLightbox) {
        setShowLightbox(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showLightbox]);

  useEffect(() => {
    setCandidateIndex(0);
    setAllFailed(candidates.length === 0);
  }, [photoUrl, refreshState?.version]);

  const currentSrc = !allFailed && candidates.length > 0 ? candidates[candidateIndex] : null;
  const lightboxSrc =
    !allFailed && lightboxCandidates.length > 0
      ? lightboxCandidates[Math.min(candidateIndex, lightboxCandidates.length - 1)]
      : currentSrc;
  const initial = effectiveName ? effectiveName.trim().charAt(0).toUpperCase() : '?';
  const isDrive = isGoogleDriveLink(photoUrl);

  const handleImageError = () => {
    if (candidateIndex + 1 < candidates.length) {
      // Try next CDN format
      setCandidateIndex((prev) => prev + 1);
    } else {
      // All candidate URLs failed to load
      setAllFailed(true);
      setIsRefreshing(false);
    }
  };

  const handleRefreshPhoto = (e: React.MouseEvent) => {
    e.stopPropagation();
    const version = markDrivePhotoRefreshed(photoUrl) ?? Date.now();
    setIsRefreshing(true);
    setAllFailed(false);
    setCandidateIndex(0);
    setRefreshState({ version, force: true });
  };

  return (
    <>
      <div
        className={`relative shrink-0 overflow-hidden font-bold flex items-center justify-center select-none bg-slate-100 ${sizeClasses[size]} ${
          allowPreview && currentSrc ? 'cursor-pointer group' : ''
        } ${className}`}
        onClick={(e) => {
          if (allowPreview && currentSrc) {
            e.stopPropagation();
            setShowLightbox(true);
          }
        }}
        title={allFailed && photoUrl ? 'Photo link could not be loaded. If using Google Drive, make sure link sharing is set to "Anyone with the link".' : effectiveName}
      >
        {currentSrc ? (
          <>
            <img
              src={currentSrc}
              alt={effectiveName}
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover object-center transition duration-200 group-hover:scale-105"
              onLoad={() => setIsRefreshing(false)}
              onError={handleImageError}
              loading="lazy"
            />
            {allowPreview && (
              <div className="absolute inset-0 bg-slate-950/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white">
                <Eye className="w-5 h-5 drop-shadow" />
              </div>
            )}
          </>
        ) : (
          <div className="w-full h-full bg-gradient-to-tr from-slate-900 via-sky-900 to-slate-800 text-white flex flex-col items-center justify-center shadow-xs">
            <span>{initial}</span>
            {photoUrl && allFailed && (
              <span className="text-[9px] font-normal text-amber-300 opacity-90 leading-none">!</span>
            )}
          </div>
        )}
      </div>

      {/* Lightbox Modal for Enlarge View */}
      {showLightbox && lightboxSrc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-150 cursor-pointer"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setShowLightbox(false);
          }}
        >
          <div
            className="relative bg-white rounded-2xl shadow-2xl border border-slate-700 max-w-lg w-full overflow-hidden p-4 space-y-3 cursor-default"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-2 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <ImageIcon className="w-4 h-4 text-sky-600" />
                <span className="font-bold text-sm text-slate-900">{effectiveName} — Profile Photo</span>
              </div>
              <button
                onClick={() => setShowLightbox(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-800 hover:bg-slate-100 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="rounded-xl overflow-hidden bg-slate-100 max-h-[70vh] flex items-center justify-center p-2 border border-slate-200">
              <img
                src={lightboxSrc}
                alt={effectiveName}
                referrerPolicy="no-referrer"
                onLoad={() => setIsRefreshing(false)}
                onError={handleImageError}
                className="w-full h-auto max-h-[65vh] object-contain rounded-lg shadow-xs"
              />
            </div>

            <div className="flex items-center justify-between text-xs text-slate-500 pt-1 gap-2">
              <span>China Visa Client Identification Photo</span>
              <div className="flex items-center gap-3">
                {isDrive && (
                  <button
                    type="button"
                    onClick={handleRefreshPhoto}
                    disabled={isRefreshing}
                    className="text-slate-600 hover:text-sky-700 disabled:opacity-60 font-semibold flex items-center gap-1 cursor-pointer transition"
                    title="Fetch latest version from Google Drive"
                  >
                    <RefreshCw className={`w-3 h-3 ${isRefreshing ? 'animate-spin' : ''}`} />
                    <span>{isRefreshing ? 'Reloading...' : 'Reload from Drive'}</span>
                  </button>
                )}
                {photoUrl && (
                  <a
                    href={photoUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-sky-700 hover:text-sky-900 font-semibold flex items-center gap-1 underline"
                  >
                    <span>Open Original in Drive</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
