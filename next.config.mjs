/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'export',
  serverExternalPackages: [
    'firebase',
    '@firebase/auth',
    '@firebase/firestore',
    '@firebase/storage',
    '@grpc/grpc-js'
  ]
};

export default nextConfig;

