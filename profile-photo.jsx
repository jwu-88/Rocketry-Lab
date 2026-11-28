import React, { useEffect, useState } from 'react';

const PRIVATE_PHOTO_PREFIX = 'rocket-profile:';

/** Loads account avatars from Firebase Storage without exposing a public token URL. */
export default function ProfilePhoto({ user, className, alt = '', fallback }) {
  const uid = user?.uid || '';
  const photoURL = String(user?.photoURL || '');
  const isPrivatePhoto = Boolean(uid && photoURL.startsWith(PRIVATE_PHOTO_PREFIX) && photoURL.endsWith(`:${uid}`));
  const [privatePhotoSrc, setPrivatePhotoSrc] = useState('');

  useEffect(() => {
    let active = true;
    let objectURL = '';
    setPrivatePhotoSrc('');
    if (isPrivatePhoto) {
      import('./firebase-client.js').then(({ getProfilePhotoBlob }) => getProfilePhotoBlob(user))
        .then(blob => {
          if (!active) return;
          objectURL = URL.createObjectURL(blob);
          setPrivatePhotoSrc(objectURL);
        })
        .catch(() => {});
    }
    return () => {
      active = false;
      if (objectURL) URL.revokeObjectURL(objectURL);
    };
  }, [uid, photoURL]);

  const source = isPrivatePhoto ? privatePhotoSrc : photoURL.startsWith('https://') ? photoURL : '';
  return source
    ? <img className={className} src={source} alt={alt} referrerPolicy="no-referrer" />
    : fallback ?? null;
}
