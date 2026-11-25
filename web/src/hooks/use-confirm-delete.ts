import { App } from "antd";
import { useCallback, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

type ConfirmDeleteOptions = {
    title: string;
    content?: ReactNode;
    okText?: string;
    onOk: () => void | Promise<void>;
};

/**
 * 删除、清空、恢复默认这类不可撤销动作的统一确认。
 *
 * 各页面自己写 modal.confirm 时，危险色、按钮文案、取消文案经常不一致，
 * 有的干脆没有确认。这里只统一「怎么问」，动作本身仍由调用方决定。
 */
export function useConfirmDelete() {
    const { modal } = App.useApp();
    const { t } = useTranslation();

    return useCallback(
        ({ title, content, okText, onOk }: ConfirmDeleteOptions) => {
            modal.confirm({
                title,
                content,
                okText: okText ?? t("common.delete"),
                cancelText: t("common.cancel"),
                okButtonProps: { danger: true },
                onOk,
            });
        },
        [modal, t],
    );
}
