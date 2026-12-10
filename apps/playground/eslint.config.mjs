import js from "@eslint/js"
import { defineConfig, globalIgnores } from "eslint/config"
import ts from "typescript-eslint"

const __dirname = import.meta.dirname

export default defineConfig([
    globalIgnores(["dist/**", "node_modules/**"]),

    {
        files: ["**/*.ts"],
        languageOptions: {
            parser: ts.parser,
            parserOptions: {
                tsconfigRootDir: __dirname,
                project: "tsconfig.json",
            },
        },
        plugins: {
            js,
            ts,
        },
        extends: [js.configs.recommended, ...ts.configs.recommendedTypeChecked],
    },
    {
        // node:test 的 before/after/it 回调由测试 runner 接管，无需显式 await。
        files: ["**/*.test.ts"],
        rules: {
            "@typescript-eslint/no-floating-promises": "off",
        },
    },
])
