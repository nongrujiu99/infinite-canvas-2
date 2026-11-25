import { useMemo } from "react";

import { ECOM_DEFAULT_STYLE_ID, type EcomStyle } from "@/constant/ecom/styles";
import { useActiveEcomStyles } from "@/stores/studio/use-ecom-style-store";
import { useEcomStudioStore } from "@/stores/studio/use-ecom-studio-store";

/**
 * 当前生效的视觉配方。
 *
 * 平台与场景移除后，配方是画面唯一的来源，所以这里必须有确定的结果：
 * 没选过用默认配方，选中的配方被删掉或停用后也回退默认——
 * 否则生成按钮会因为「没有 style」而永久变灰，用户找不出原因。
 */
export function useEcomStyle(): { style: EcomStyle | undefined; isDefault: boolean } {
    const styleId = useEcomStudioStore((state) => state.styleId);
    const styles = useActiveEcomStyles();

    return useMemo(() => {
        const selected = styleId ? styles.find((item) => item.id === styleId) : undefined;
        const style = selected ?? styles.find((item) => item.id === ECOM_DEFAULT_STYLE_ID) ?? styles[0];
        return { style, isDefault: !selected };
    }, [styleId, styles]);
}
