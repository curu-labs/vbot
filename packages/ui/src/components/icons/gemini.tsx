import type { IconSvgProps } from "./type";


export const GeminiIcon: React.FC<IconSvgProps> = ({
    size = 16,
    width,
    height,
    ...props
}) => (
    <svg
        viewBox="0 0 1024 1024"
        width={width || size}
        height={height || size}
        fill="currentColor"
        aria-hidden="true"
        {...props}
    >
        <path d="M960 512.896A477.248 477.248 0 0 0 512.896 960h-1.792A477.184 477.184 0 0 0 64 512.896v-1.792A477.184 477.184 0 0 0 511.104 64h1.792A477.248 477.248 0 0 0 960 511.104z" fill="#448AFF" p-id="16640"></path>
    </svg>
);
