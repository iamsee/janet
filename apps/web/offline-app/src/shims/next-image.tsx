import React from 'react';
/** next/image 的最小垫片 */
export default function Image({ src, alt, width, height, ...rest }: any) {
  const url = typeof src === 'string' ? src : src?.src || '';
  return <img src={url} alt={alt || ''} width={width} height={height} {...rest} />;
}
