import tsPlugin from "@typescript-eslint/eslint-plugin";
import obsidianmdPlugin from "eslint-plugin-obsidianmd";
import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
    {
        ignores: [
            "node_modules/",
            "dist/",
            "*.js"
        ]
    },

    // Base configuration applying to all TypeScript files
    {
        files: ["src/**/*.ts"],
        extends: [
            js.configs.recommended,
            ...tseslint.configs.recommended,
        ],
        languageOptions: {
            ecmaVersion: "latest",
            sourceType: "module",
        },
        rules: {
            ...js.configs.recommended.rules,
            ...tsPlugin.configs.recommended.rules,
            ...obsidianmdPlugin.configs.recommended.rules,
            // Allows use of loose typing for external libraries like the dice box engine
            "@typescript-eslint/no-explicit-any": "off",

            // Warns about unused variables but lets you prefix them with an underscore if intentional
            "@typescript-eslint/no-unused-vars": [
                "warn",
                { "argsIgnorePattern": "^_" }
            ],

            // Allows standard debugging statements
            "no-console": "off"
        }
    }
);
