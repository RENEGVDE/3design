/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'export',
  serverExternalPackages: ['firebase', '@firebase/auth', '@firebase/firestore', '@grpc/grpc-js']
};

export default nextConfig;

