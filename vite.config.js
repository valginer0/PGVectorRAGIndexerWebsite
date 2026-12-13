import { defineConfig } from 'vite'
import { resolve } from 'path'

// https://vitejs.dev/config/
export default defineConfig(() => {
    const isRootDeploy = process.env.NETLIFY || process.env.VERCEL;
    return {
        base: isRootDeploy ? '/' : '/PGVectorRAGIndexerWebsite/',
        build: {
            rollupOptions: {
                input: {
                    main: resolve(__dirname, 'index.html'),
                    demo: resolve(__dirname, 'demo.html'),
                    scannedPdfs: resolve(__dirname, 'search-scanned-pdfs-offline.html'),
                },
            },
        },
        test: {
            environment: 'node',
            include: ['tests/**/*.test.js', 'api/**/*.test.js'],
        },
    }
})
