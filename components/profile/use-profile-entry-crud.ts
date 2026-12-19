"use client";

import { useState } from "react";
import type { FormEvent } from "react";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { getApiErrorMessage } from "@/lib/api/error-presentation";
import { cacheOwnership } from "@/lib/query-keys";

interface ProfileEntryCrudOptions<TItem extends { id: number }, TForm> {
  profileId: number | null;
  sectionLabel: string;
  queryKey: readonly unknown[];
  emptyForm: TForm;
  toFormData: (item: TItem) => TForm;
  createItem: (data: TForm, profileId: number) => Promise<unknown>;
  updateItem: (id: number, data: TForm) => Promise<unknown>;
  deleteItem: (id: number) => Promise<unknown>;
}

export function useProfileEntryCrud<TItem extends { id: number }, TForm>({
  profileId,
  sectionLabel,
  queryKey,
  emptyForm,
  toFormData,
  createItem,
  updateItem,
  deleteItem,
}: ProfileEntryCrudOptions<TItem, TForm>) {
  const queryClient = useQueryClient();
  const [isAdding, setIsAdding] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [formData, setFormData] = useState<TForm>(emptyForm);

  const addMutation = useMutation({
    mutationFn: async (data: TForm) => {
      if (!profileId) throw new Error(`Save the profile before adding ${sectionLabel}`);
      return createItem(data, profileId);
    },
    onSuccess: () => {
      void cacheOwnership.profileMutation(queryClient, queryKey);
      setIsAdding(false);
      setFormData(emptyForm);
    },
    onError: (error) => {
      toast.error(getApiErrorMessage(error, `Failed to add ${sectionLabel}`));
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, data }: { id: number; data: TForm }) => updateItem(id, data),
    onSuccess: () => {
      void cacheOwnership.profileMutation(queryClient, queryKey);
      setEditingId(null);
      setFormData(emptyForm);
    },
    onError: (error) => {
      toast.error(getApiErrorMessage(error, `Failed to update ${sectionLabel}`));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: deleteItem,
    onSuccess: () => {
      void cacheOwnership.profileMutation(queryClient, queryKey);
    },
    onError: (error) => {
      toast.error(getApiErrorMessage(error, `Failed to delete ${sectionLabel}`));
    },
  });

  return {
    isAdding,
    editingId,
    formData,
    setFormData,
    isAddPending: addMutation.isPending,
    isUpdatePending: updateMutation.isPending,
    deleteItem: (id: number) => deleteMutation.mutate(id),
    handleAddSubmit: (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      addMutation.mutate(formData);
    },
    handleEditSubmit: (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (editingId) updateMutation.mutate({ id: editingId, data: formData });
    },
    startAdding: () => setIsAdding(true),
    cancelAdding: () => {
      setIsAdding(false);
      setFormData(emptyForm);
    },
    startEditing: (item: TItem) => {
      setEditingId(item.id);
      setIsAdding(false);
      setFormData(toFormData(item));
    },
    cancelEditing: () => {
      setEditingId(null);
      setFormData(emptyForm);
    },
  };
}
