import React, { useState, useEffect, useRef, ChangeEvent } from 'react';
import { ShoppingCart, Plus, Minus, Search, X, Camera, RefreshCw, BookOpen, TriangleAlert, Undo2 } from 'lucide-react';
import { Product, MarkupSettings, ProductTemplate, OrderRecord, ArrangementRecipe, POSSettings, BunchPortion, PricingProfile, StaffPricingProfile, ProductLoss, LossReason } from '../types/Product';
import { useToast } from './Toast';
import { supabase } from '../lib/supabase';

interface OrderBuilderProps {
  templates: ProductTemplate[];
  recipes: ArrangementRecipe[];
  markupSettings: MarkupSettings;
  losses?: ProductLoss[];
  onSaveOrder: (order: OrderRecord) => Promise<OrderRecord | void> | void;
  onUpdateOrder?: (orderId: string, order: OrderRecord) => Promise<boolean | void> | boolean | void;
  onOrderChange?: (products: Product[]) => void;
  onOrderSaved?: (order: OrderRecord) => void;
  onSaveAsRecipe?: (recipe: ArrangementRecipe) => Promise<ArrangementRecipe | void>;
  onRecordLoss?: (templateId: string, quantity: number, reason: LossReason, notes?: string, lossDate?: Date) => Promise<unknown>;
  onUndoLoss?: (lossId: string) => Promise<void>;
  userRole?: 'owner' | 'manager' | 'staff';
  posSettings: POSSettings;
  initialOrder?: OrderRecord;
  pricingProfiles?: PricingProfile[];
  staffPricingProfiles?: StaffPricingProfile[];
}

interface OrderItem extends Product {
  retailPrice: number;
  totalWholesale: number;
  totalRetail: number;
  portionDivisor?: BunchPortion;
}

const PORTION_LABELS: Record<BunchPortion, string> = {
  1: 'Full',
  2: 'Half',
  3: 'Third',
  4: 'Quarter'
};

const PORTION_DIVISORS: BunchPortion[] = [1, 2, 3, 4];

const REASON_LABELS: Record<LossReason, string> = {
  spoiled: 'Spoiled',
  damaged: 'Damaged',
  unsold: 'Unsold / wilted',
  other: 'Other'
};

const OrderBuilder: React.FC<OrderBuilderProps> = ({
  templates,
  recipes,
  markupSettings,
  losses = [],
  onSaveOrder,
  onUpdateOrder,
  onOrderChange,
  onOrderSaved,
  onSaveAsRecipe,
  onRecordLoss,
  onUndoLoss,
  userRole = 'owner',
  posSettings,
  initialOrder,
  pricingProfiles,
  staffPricingProfiles
}) => {
  const { showToast } = useToast();
  const [orderItems, setOrderItems] = useState<OrderItem[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [orderName, setOrderName] = useState('');
  const [notes, setNotes] = useState('');
  const [photo, setPhoto] = useState<string>('');
  const [staffName, setStaffName] = useState('');
  const [staffId, setStaffId] = useState('');
  const [customerBudget, setCustomerBudget] = useState<string>('');
  // For staff: the server-computed working budget (customer price minus labor)
  // null = not yet fetched or no budget entered
  const [workingBudgetForStaff, setWorkingBudgetForStaff] = useState<number | null>(null);
  const [workingBudgetLoading, setWorkingBudgetLoading] = useState(false);
  const [arrangementMode, setArrangementMode] = useState<'custom' | 'recipe'>('custom');
  const [recipeSearchTerm, setRecipeSearchTerm] = useState('');
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [showRecipeSuggestions, setShowRecipeSuggestions] = useState(false);
  const [quantityInputs, setQuantityInputs] = useState<Record<string, string>>({});
  const [editingOrderId, setEditingOrderId] = useState<string | null>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);

  // Save-to-recipe modal state (owner only)
  const [showRecipeModal, setShowRecipeModal] = useState(false);
  const [recipeNameInput, setRecipeNameInput] = useState('');
  const [savingRecipe, setSavingRecipe] = useState(false);

  // Staff loss-entry modal state
  const [lossTemplate, setLossTemplate] = useState<ProductTemplate | null>(null);
  const [lossQty, setLossQty] = useState('');
  const [lossReason, setLossReason] = useState<LossReason>('spoiled');
  const [lossNotes, setLossNotes] = useState('');
  const [savingLoss, setSavingLoss] = useState(false);
  const [showLossHistory, setShowLossHistory] = useState(false);

  // Pricing profile selection (occasion-based pricing)
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [profileTemplates, setProfileTemplates] = useState<ProductTemplate[] | null>(null);
  const [profileTemplatesLoading, setProfileTemplatesLoading] = useState(false);

  // Determine which profiles to show: staff see only id+name, owners see full data
  const availableProfiles = userRole === 'staff' ? staffPricingProfiles : pricingProfiles;

  // Auto-select the default profile (or first profile) when profiles are loaded
  useEffect(() => {
    if (!availableProfiles || availableProfiles.length === 0) return;
    if (selectedProfileId && availableProfiles.some(p => p.id === selectedProfileId)) return;
    const defaultProfile = (availableProfiles as any[]).find(p => p.is_default) || availableProfiles[0];
    setSelectedProfileId(defaultProfile.id);
  }, [availableProfiles, selectedProfileId]);

  // For staff: when a profile is selected, fetch templates with that profile's markup applied
  useEffect(() => {
    if (userRole !== 'staff' || !selectedProfileId) {
      setProfileTemplates(null);
      return;
    }
    let cancelled = false;
    setProfileTemplatesLoading(true);
    (async () => {
      try {
        const { data, error } = await supabase.rpc('get_staff_product_templates_with_profile', {
          p_profile_id: selectedProfileId
        });
        if (!cancelled) {
          if (error) {
            console.error('Error loading profile templates:', error);
          } else if (data && Array.isArray(data)) {
            const mapped: ProductTemplate[] = data.map((t: any) => ({
              id: t.id,
              name: t.name,
              wholesaleCost: 0, // never exposed to staff
              retailPrice: Number(t.retail_price),
              type: t.type,
              unit: t.unit,
              inventoryCount: t.inventory_count != null ? Number(t.inventory_count) : undefined,
              lowStockThreshold: t.low_stock_threshold != null ? Number(t.low_stock_threshold) : undefined,
              lastUsed: t.last_used ? new Date(t.last_used) : new Date()
            }));
            setProfileTemplates(mapped);
          }
        }
      } catch (err) {
        console.error('Error fetching profile templates:', err);
      } finally {
        if (!cancelled) setProfileTemplatesLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [userRole, selectedProfileId]);

  // The effective markup settings: if an owner has a profile selected, use its values;
  // otherwise fall back to the passed-in markupSettings
  const effectiveMarkup: MarkupSettings = React.useMemo(() => {
    if (userRole !== 'staff' && pricingProfiles && selectedProfileId) {
      const profile = pricingProfiles.find(p => p.id === selectedProfileId);
      if (profile) {
        return {
          stem: profile.stem,
          vase: profile.vase,
          accessory: profile.accessory,
          other: profile.other,
          bunch: profile.bunch,
          laborPercent: profile.laborPercent
        };
      }
    }
    return markupSettings;
  }, [userRole, pricingProfiles, selectedProfileId, markupSettings]);

  // The effective templates: for staff with a profile, use the profile-fetched templates;
  // otherwise use the passed-in templates
  const effectiveTemplates = profileTemplates || templates;

  // Load initial order data if editing
  useEffect(() => {
    if (initialOrder) {
      setEditingOrderId(initialOrder.id);
      setOrderName(initialOrder.name);
      setNotes(initialOrder.notes || '');
      setPhoto(initialOrder.photo || '');
      setStaffName(initialOrder.staffName || '');
      setStaffId(initialOrder.staffId || '');
      if (initialOrder.customerPrice != null) {
        setCustomerBudget(initialOrder.customerPrice.toString());
      }
      if (initialOrder.pricingProfileId) {
        setSelectedProfileId(initialOrder.pricingProfileId);
      }

      // Convert products to OrderItems
      const items: OrderItem[] = initialOrder.products.map(product => {
        const isBunch = (product.unit ?? 'stem') === 'bunch';
        const divisor = isBunch && product.portionDivisor ? product.portionDivisor : 1;

        // Staff orders have wholesaleCost=0 (hidden), so use the saved retailPrice snapshot
        // when available instead of recalculating from wholesale * markup.
        const retailPrice = product.retailPrice != null
          ? product.retailPrice
          : Math.round(product.wholesaleCost * effectiveMarkup[isBunch ? 'bunch' : product.type] * 100) / 100;
        const totalWholesale = product.wholesaleCost * product.quantity;
        const totalRetail = isBunch ? retailPrice : retailPrice * product.quantity;

        return {
          id: product.id,
          name: product.name,
          wholesaleCost: product.wholesaleCost,
          quantity: product.quantity,
          type: product.type,
          unit: product.unit,
          portionDivisor: product.portionDivisor,
          retailPrice,
          totalWholesale,
          totalRetail
        };
      });

      setOrderItems(items);
    }
  }, [initialOrder]);

  // For staff: fetch working budget from server whenever the customer budget or profile changes.
  // The server applies the labor deduction without revealing the percentage.
  useEffect(() => {
    if (userRole !== 'staff') return;
    const val = parseFloat(customerBudget);
    if (!customerBudget || isNaN(val) || val <= 0) {
      setWorkingBudgetForStaff(null);
      setWorkingBudgetLoading(false);
      return;
    }
    setWorkingBudgetForStaff(null);
    let cancelled = false;
    setWorkingBudgetLoading(true);
    const timer = setTimeout(async () => {
      const rpcName = selectedProfileId
        ? 'get_working_budget_for_staff_with_profile'
        : 'get_working_budget_for_staff';
      const rpcParams = selectedProfileId
        ? { p_customer_budget: val, p_profile_id: selectedProfileId }
        : { p_customer_budget: val };
      const { data, error } = await supabase.rpc(rpcName, rpcParams);
      if (!cancelled) {
        setWorkingBudgetLoading(false);
        if (error) {
          console.error('Working budget RPC error:', error);
        } else if (data && Array.isArray(data) && data.length > 0) {
          setWorkingBudgetForStaff(Number(data[0].working_budget));
        }
      }
    }, 400);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [customerBudget, userRole, selectedProfileId]);
  
  const filteredTemplates = effectiveTemplates.filter((template: ProductTemplate) =>
    template.name.toLowerCase().includes(searchTerm.toLowerCase().trim())
  );

  const filteredRecipes = recipes.filter((recipe: ArrangementRecipe) =>
    recipe.name.toLowerCase().includes(recipeSearchTerm.toLowerCase().trim())
  );

  const addItemFromTemplate = (template: ProductTemplate, quantity: number = 1, portionDivisor?: BunchPortion) => {
    const isBunch = (template.unit ?? 'stem') === 'bunch';
    const divisor = isBunch ? (portionDivisor ?? 1) : 1;

    // Use pre-computed retailPrice when available (staff templates from secure RPC)
    const fullRetail = template.retailPrice ?? Math.round(template.wholesaleCost * effectiveMarkup[isBunch ? 'bunch' : template.type] * 100) / 100;
    const retailPrice = isBunch ? Math.round((fullRetail / divisor) * 100) / 100 : fullRetail;
    const portionWholesale = Math.round((template.wholesaleCost / divisor) * 100) / 100;
    const totalWholesale = isBunch ? portionWholesale : template.wholesaleCost * quantity;
    const totalRetail = isBunch ? retailPrice : retailPrice * quantity;

    const newItem: OrderItem = {
      id: `order-item-${Date.now()}-${Math.random()}`,
      templateId: template.id,
      name: template.name,
      wholesaleCost: isBunch ? portionWholesale : template.wholesaleCost,
      quantity: isBunch ? 1 : quantity,
      type: template.type,
      unit: template.unit ?? 'stem',
      portionDivisor: isBunch ? divisor : undefined,
      retailPrice,
      totalWholesale,
      totalRetail
    };

    const updatedItems = [newItem, ...orderItems];
    setOrderItems(updatedItems);
    setSearchTerm('');
    setShowSuggestions(false);
    
    // Notify parent of order changes for Staff Training Mode
    if (onOrderChange) {
      const updatedProducts = updatedItems.map((item: OrderItem) => ({
        id: item.id,
        name: item.name,
        wholesaleCost: item.wholesaleCost,
        quantity: item.quantity,
        type: item.type,
        unit: item.unit,
        portionDivisor: item.portionDivisor
      }));
      onOrderChange(updatedProducts);
    }
  };

  const addItemsFromRecipe = (recipe: ArrangementRecipe) => {
    const newItems: OrderItem[] = [];
    let missingIngredients: string[] = [];

    recipe.ingredients.forEach(ingredient => {
      // Try to find matching template
      const template = effectiveTemplates.find((t: ProductTemplate) =>
        t.name.toLowerCase().includes(ingredient.name.toLowerCase()) ||
        ingredient.name.toLowerCase().includes(t.name.toLowerCase())
      );

      if (template) {
        const isBunch = (template.unit ?? 'stem') === 'bunch' || ingredient.type === 'bunch';
        const divisor = isBunch ? (ingredient.portionDivisor ?? 1) : 1;
        // Use pre-computed retailPrice when available (staff templates from secure RPC)
        const fullRetail = template.retailPrice ?? Math.round(template.wholesaleCost * effectiveMarkup[isBunch ? 'bunch' : ingredient.type] * 100) / 100;
        const retailPrice = Math.round((fullRetail / divisor) * 100) / 100;
        const portionWholesale = Math.round((template.wholesaleCost / divisor) * 100) / 100;
        const totalWholesale = isBunch ? portionWholesale : template.wholesaleCost * ingredient.quantity;
        const totalRetail = isBunch ? retailPrice : retailPrice * ingredient.quantity;

        const newItem: OrderItem = {
          id: `recipe-item-${Date.now()}-${Math.random()}`,
          templateId: template.id,
          name: ingredient.name,
          wholesaleCost: isBunch ? portionWholesale : template.wholesaleCost,
          quantity: isBunch ? 1 : ingredient.quantity,
          type: ingredient.type,
          unit: template.unit ?? (isBunch ? 'bunch' : 'stem'),
          portionDivisor: isBunch ? divisor : undefined,
          retailPrice,
          totalWholesale,
          totalRetail
        };
        newItems.push(newItem);
      } else {
        missingIngredients.push(ingredient.name);
      }
    });

    if (missingIngredients.length > 0) {
      showToast(`Missing ingredients: ${missingIngredients.join(', ')}. Add these to your product library first.`, 'warning');
      return;
    }

    setOrderItems([...orderItems, ...newItems]);
    setOrderName(recipe.name);
    setRecipeSearchTerm('');
    setShowRecipeSuggestions(false);
    
    // Notify parent of order changes for Staff Training Mode
    if (onOrderChange) {
      const updatedProducts = [...orderItems, ...newItems].map((item: OrderItem) => ({
        id: item.id,
        name: item.name,
        wholesaleCost: item.wholesaleCost,
        quantity: item.quantity,
        type: item.type,
        unit: item.unit,
        portionDivisor: item.portionDivisor
      }));
      onOrderChange(updatedProducts);
    }
  };

  const updateItemQuantity = (itemId: string, newQuantity: number) => {
    if (newQuantity <= 0) {
      removeItem(itemId);
      return;
    }

    const updatedItems = orderItems.map(item => {
      if (item.id === itemId) {
        // Bunch items always have quantity 1 (portion controls the amount)
        if ((item.unit ?? 'stem') === 'bunch') return item;
        const totalWholesale = item.wholesaleCost * newQuantity;
        const totalRetail = item.retailPrice * newQuantity;
        return {
          ...item,
          quantity: newQuantity,
          totalWholesale,
          totalRetail
        };
      }
      return item;
    });
    
    setOrderItems(updatedItems);
    
    // Notify parent of order changes for Staff Training Mode
    if (onOrderChange) {
      const updatedProducts = updatedItems.map((item: OrderItem) => ({
        id: item.id,
        name: item.name,
        wholesaleCost: item.wholesaleCost,
        quantity: item.quantity,
        type: item.type,
        unit: item.unit,
        portionDivisor: item.portionDivisor
      }));
      onOrderChange(updatedProducts);
    }
  };

  const updateItemPortion = (itemId: string, newDivisor: BunchPortion) => {
    setOrderItems(orderItems.map((item: OrderItem) => {
      if (item.id === itemId && (item.unit ?? 'stem') === 'bunch') {
        // Derive full-bunch values from the current portion
        const currentDivisor = item.portionDivisor ?? 1;
        const fullRetail = item.retailPrice * currentDivisor;
        const fullWholesale = item.wholesaleCost * currentDivisor;
        const newRetail = Math.round((fullRetail / newDivisor) * 100) / 100;
        const newWholesale = Math.round((fullWholesale / newDivisor) * 100) / 100;
        return {
          ...item,
          portionDivisor: newDivisor,
          retailPrice: newRetail,
          wholesaleCost: newWholesale,
          totalWholesale: newWholesale,
          totalRetail: newRetail
        };
      }
      return item;
    }));
  };

  const updateItemRetailPrice = (itemId: string, newRetailPrice: number) => {
    setOrderItems(orderItems.map((item: OrderItem) => {
      if (item.id === itemId) {
        const totalRetail = newRetailPrice * item.quantity;
        return {
          ...item,
          retailPrice: newRetailPrice,
          totalRetail
        };
      }
      return item;
    }));
  };

  const removeItem = (itemId: string) => {
    const updatedItems = orderItems.filter((item: OrderItem) => item.id !== itemId);
    setOrderItems(updatedItems);
    
    // Notify parent of order changes for Staff Training Mode
    if (onOrderChange) {
      const updatedProducts = updatedItems.map((item: OrderItem) => ({
        id: item.id,
        name: item.name,
        wholesaleCost: item.wholesaleCost,
        quantity: item.quantity,
        type: item.type,
        unit: item.unit,
        portionDivisor: item.portionDivisor
      }));
      onOrderChange(updatedProducts);
    }
  };

  const clearOrder = () => {
    setOrderItems([]);
    setOrderName('');
    setNotes('');
    setPhoto('');
    setCustomerBudget('');
    setArrangementMode('custom');
    setRecipeSearchTerm('');
    setSearchTerm('');
    setEditingOrderId(null);
    // Keep staff info for next order

    // Notify parent of order changes for Staff Training Mode
    if (onOrderChange) {
      onOrderChange([]);
    }
  };

  // Expose clearOrder function globally for POS integration
  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.clearCurrentOrder = clearOrder;
    }
    return () => {
      if (typeof window !== 'undefined') {
        delete window.clearCurrentOrder;
      }
    };
  }, []);

  const handlePhotoUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (e) => {
        setPhoto(e.target?.result as string);
      };
      reader.readAsDataURL(file);
    }
  };

  // Save the current arrangement as a reusable recipe (owner only).
  // No customer/order details are carried over and inventory is not touched.
  const handleSaveAsRecipe = async () => {
    if (!onSaveAsRecipe) return;
    const name = recipeNameInput.trim();
    if (!name) {
      showToast('Please give the recipe a name.', 'warning');
      return;
    }
    if (orderItems.length === 0) {
      showToast('Add at least one product before saving as a recipe.', 'warning');
      return;
    }
    if (recipes.some((r: ArrangementRecipe) => r.name.toLowerCase() === name.toLowerCase())) {
      showToast(`A recipe named "${name}" already exists. Pick a different name.`, 'warning');
      return;
    }
    setSavingRecipe(true);
    try {
      const ingredients = orderItems.map((item: OrderItem) => ({
        name: item.name,
        quantity: item.quantity,
        type: (item.unit === 'bunch' ? 'bunch' : item.type) as 'stem' | 'vase' | 'accessory' | 'other' | 'bunch',
        portionDivisor: item.portionDivisor,
        notes: undefined
      }));
      const laborPct = effectiveMarkup.laborPercent ?? null;
      const budgetVal = customerBudget ? parseFloat(customerBudget) : null;
      await onSaveAsRecipe({
        id: Date.now().toString(),
        name,
        description: undefined,
        websitePrice: budgetVal ?? totalRetail,
        ingredients,
        lastUpdated: new Date(),
        laborPercent: laborPct
      });
      showToast(`Saved "${name}" to arrangement recipes.`, 'success');
      setShowRecipeModal(false);
      setRecipeNameInput('');
    } catch (err: any) {
      showToast(`Failed to save recipe: ${err?.message ?? 'Unknown error'}`, 'error');
    } finally {
      setSavingRecipe(false);
    }
  };

  const handleRecordLoss = async () => {
    if (!onRecordLoss || !lossTemplate) return;
    const qty = parseFloat(lossQty);
    if (isNaN(qty) || qty <= 0) {
      showToast('Please enter a quantity greater than zero.', 'warning');
      return;
    }
    setSavingLoss(true);
    try {
      await onRecordLoss(lossTemplate.id, qty, lossReason, lossNotes.trim() || undefined);
      showToast(`Recorded loss of ${qty} × ${lossTemplate.name}`, 'success');
      setLossTemplate(null);
      setLossQty('');
      setLossReason('spoiled');
      setLossNotes('');
    } catch {
      showToast('Failed to record the loss. Please try again.', 'error');
    } finally {
      setSavingLoss(false);
    }
  };

  const handleSaveOrder = async () => {
    if (!orderName.trim() || orderItems.length === 0) {
      if (!orderName.trim()) {
        showToast('Please enter an order name before saving.', 'warning');
      } else {
        showToast('Please add at least one item to the order.', 'warning');
      }
      return;
    }

    if (userRole === 'staff' && !staffName.trim()) {
      showToast('Please enter your name before saving the order.', 'warning');
      return;
    }

    console.log(editingOrderId ? 'Updating order with items:' : 'Creating order with items:', orderItems);
    console.log('Current POS settings:', posSettings);

    const totalWholesale = orderItems.reduce((sum: number, item: OrderItem) => sum + item.totalWholesale, 0);
    const totalRetail = orderItems.reduce((sum: number, item: OrderItem) => sum + item.totalRetail, 0);

    // When labor is configured and a customer budget was entered, profit accounts for labor
    const budgetVal = customerBudget ? parseFloat(customerBudget) : null;
    const laborPct = effectiveMarkup.laborPercent ?? 0;
    const laborAmount = (budgetVal && laborPct > 0) ? budgetVal * (laborPct / 100) : null;
    const customerPrice = budgetVal ?? null;
    const profit = customerPrice != null && laborAmount != null
      ? customerPrice - totalWholesale - laborAmount
      : totalRetail - totalWholesale;

    const order: OrderRecord = {
      id: editingOrderId || Date.now().toString(),
      name: orderName,
      date: new Date(),
      products: orderItems.map((item: OrderItem) => ({
        id: item.id,
        templateId: item.templateId,
        name: item.name,
        wholesaleCost: item.wholesaleCost,
        quantity: item.quantity,
        type: item.type,
        unit: item.unit,
        portionDivisor: item.portionDivisor,
        retailPrice: item.retailPrice
      })),
      totalWholesale,
      totalRetail,
      profit,
      photo: photo || undefined,
      notes: notes || undefined,
      staffName: staffName || undefined,
      staffId: staffId || undefined,
      customerPrice,
      pricingProfileId: selectedProfileId,
      laborAmount
    };

    console.log('Final order object:', order);

    // Save or update the order
    let savedOrder: OrderRecord | undefined;
    try {
      if (editingOrderId && onUpdateOrder) {
        const success = await onUpdateOrder(editingOrderId, order);
        if (success === false) return;
      } else {
        const result = await onSaveOrder(order);
        if (result) savedOrder = result;
      }
    } catch (err: any) {
      showToast(`Failed to save order: ${err?.message ?? 'Unknown error'}`, 'error');
      return;
    }

    showToast(editingOrderId ? 'Order updated!' : 'Order saved!', 'success');

    if (onOrderSaved && savedOrder) {
      onOrderSaved(savedOrder);
    } else {
      setTimeout(() => clearOrder(), 100);
    }
  };

  const totalWholesale = orderItems.reduce((sum: number, item: OrderItem) => sum + item.totalWholesale, 0);
  const totalRetail = orderItems.reduce((sum: number, item: OrderItem) => sum + item.totalRetail, 0);
  const profit = totalRetail - totalWholesale;

  const getTypeColor = (type: string) => {
    switch (type) {
      case 'stem': return 'bg-green-100 text-green-800';
      case 'vase': return 'bg-blue-100 text-blue-800';
      case 'accessory': return 'bg-purple-100 text-purple-800';
      case 'other': return 'bg-gray-100 text-gray-800';
      default: return 'bg-gray-100 text-gray-800';
    }
  };

  return (
    <div className="bg-white rounded-lg shadow-md p-6">
      <div className="flex items-center gap-2 mb-6">
        <ShoppingCart className="w-5 h-5 text-blue-600" />
        <h2 className="text-xl font-semibold text-gray-800">
          {editingOrderId
            ? 'Edit Order'
            : userRole === 'staff'
              ? 'Create Arrangement'
              : 'Create New Order'
          }
        </h2>
        {editingOrderId && (
          <span className="bg-blue-100 text-blue-800 text-xs font-semibold px-2 py-1 rounded-full">
            EDITING
          </span>
        )}
        {userRole === 'staff' && !editingOrderId && (
          <span className="bg-purple-100 text-purple-800 text-xs font-semibold px-2 py-1 rounded-full">
            STAFF MODE
          </span>
        )}
      </div>

      {/* Occasion / Pricing Profile Selector */}
      {availableProfiles && availableProfiles.length > 0 && (
        <div className="flex items-center gap-3 bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3 mb-6">
          <label className="text-sm font-medium text-emerald-800 whitespace-nowrap">
            Occasion
          </label>
          <select
            value={selectedProfileId || ''}
            onChange={(e) => setSelectedProfileId(e.target.value || null)}
            className="px-3 py-1.5 border border-emerald-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-white"
          >
            {availableProfiles.map((profile) => (
              <option key={profile.id} value={profile.id}>
                {profile.name}{(profile as any).is_default ? ' (default)' : ''}
              </option>
            ))}
          </select>
          <span className="text-xs text-emerald-600">
            {userRole === 'staff'
              ? 'Pricing is automatically applied based on the occasion'
              : 'Selects which markup and labor settings apply to this arrangement'}
          </span>
        </div>
      )}

      {/* Budget input — owner/manager */}
      {userRole !== 'staff' && (
        <div className="flex items-center gap-3 bg-blue-50 border border-blue-200 rounded-lg px-4 py-3 mb-6">
          <label className="text-sm font-medium text-blue-800 whitespace-nowrap">
            Customer Price ($)
          </label>
          <input
            type="number"
            step="0.01"
            min="0"
            value={customerBudget}
            onChange={(e) => setCustomerBudget(e.target.value)}
            className="w-36 px-3 py-1.5 border border-blue-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            placeholder="e.g., 75.00"
          />
          <span className="text-xs text-blue-600">Enter what the customer is paying to track budget as you build</span>
        </div>
      )}

      {/* Staff Mode: Budget and Mode Selection */}
      {userRole === 'staff' && (
        <div className="bg-purple-50 border border-purple-200 rounded-lg p-6 mb-6">
          <h3 className="text-lg font-medium text-purple-800 mb-4">Customer Requirements</h3>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
            <div>
              <label className="block text-sm font-medium text-purple-700 mb-1">
                Customer's Budget ($) *
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={customerBudget}
                onChange={(e) => setCustomerBudget(e.target.value)}
                className="w-full px-3 py-2 border border-purple-300 rounded-md focus:outline-none focus:ring-2 focus:ring-purple-500"
                placeholder="e.g., 75.00"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-purple-700 mb-1">
                Arrangement Type
              </label>
              <div className="space-y-2">
                <label className="flex items-center">
                  <input
                    type="radio"
                    name="arrangementMode"
                    value="custom"
                    checked={arrangementMode === 'custom'}
                    onChange={(e) => setArrangementMode(e.target.value as 'custom' | 'recipe')}
                    className="mr-2 text-purple-600"
                  />
                  <span className="text-sm">Designer's Choice (Custom)</span>
                </label>
                <label className="flex items-center">
                  <input
                    type="radio"
                    name="arrangementMode"
                    value="recipe"
                    checked={arrangementMode === 'recipe'}
                    onChange={(e) => setArrangementMode(e.target.value as 'custom' | 'recipe')}
                    className="mr-2 text-purple-600"
                  />
                  <span className="text-sm">Use Existing Recipe</span>
                </label>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Product Search */}
      <div className={`mb-6 ${
        userRole === 'staff' 
          ? arrangementMode === 'recipe' 
            ? 'grid grid-cols-1' 
            : 'grid grid-cols-1'
          : 'grid grid-cols-1 lg:grid-cols-2 gap-6'
      }`}>
        {/* Recipe Search */}
        {(userRole !== 'staff' || arrangementMode === 'recipe') && (
        <div className={userRole === 'staff' ? 'mb-6' : ''}>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            {userRole === 'staff' ? '🌸 Select Recipe to Customize' : '🌸 Add Arrangement Recipe'}
          </label>
          <div className="relative">
            <div className="flex items-center">
              <Search className="w-4 h-4 text-gray-400 absolute left-3" />
              <input
                type="text"
                value={recipeSearchTerm}
                onChange={(e) => {
                  setRecipeSearchTerm(e.target.value);
                  setShowRecipeSuggestions(e.target.value.length > 0);
                }}
                onFocus={() => setShowRecipeSuggestions(recipeSearchTerm.length > 0)}
                className="w-full pl-10 pr-4 py-2 border border-emerald-300 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-500"
                placeholder={userRole === 'staff' ? 'Search recipes to start with...' : 'Search arrangement recipes...'}
              />
            </div>
            
            {showRecipeSuggestions && filteredRecipes.length > 0 && (
              <div className="absolute z-10 w-full mt-1 bg-white border border-gray-300 rounded-md shadow-lg max-h-60 overflow-y-auto">
                {filteredRecipes.map((recipe: ArrangementRecipe) => {
                  const totalIngredients = recipe.ingredients.reduce((sum: number, ing: any) => sum + ing.quantity, 0);
                  return (
                    <div
                      key={recipe.id}
                      onClick={() => addItemsFromRecipe(recipe)}
                      className="p-3 hover:bg-emerald-50 cursor-pointer border-b border-gray-100 last:border-b-0"
                    >
                      <div className="flex justify-between items-center">
                        <div>
                          <div className="font-medium text-gray-800">{recipe.name}</div>
                          <div className="text-sm text-gray-500">
                            {totalIngredients} items • Website: ${recipe.websitePrice.toFixed(2)}
                          </div>
                          <div className="text-xs text-emerald-600">
                            {userRole === 'staff' ? 'Click to start with this recipe (you can modify)' : 'Click to add all ingredients to order'}
                          </div>
                        </div>
                        {recipe.photo && (
                          <img
                            src={recipe.photo}
                            alt={recipe.name}
                            className="w-12 h-12 object-cover rounded-md"
                          />
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
        )}

        {/* Individual Product Search */}
        {(userRole !== 'staff' || arrangementMode === 'custom') && (
        <div className={userRole === 'staff' ? 'mb-6' : ''}>
        <div className="flex items-center justify-between mb-2">
          <label className="block text-sm font-medium text-gray-700">
            {userRole === 'staff' ? '🌹 Build Custom Arrangement' : '🌹 Add Individual Products'}
          </label>
          {userRole === 'staff' && onRecordLoss && (
            <button
              onClick={() => setShowLossHistory(!showLossHistory)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 hover:text-amber-800 hover:bg-amber-50 px-2 py-1 rounded-md border border-amber-200 transition-colors"
            >
              <TriangleAlert className="w-3.5 h-3.5" />
              Losses{losses.length > 0 ? ` (${losses.length})` : ''}
            </button>
          )}
        </div>
        <div className="relative">
          <div className="flex items-center">
            <Search className="w-4 h-4 text-gray-400 absolute left-3" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => {
                setSearchTerm(e.target.value);
                setShowSuggestions(e.target.value.trim().length > 0);
              }}
              onFocus={() => setShowSuggestions(searchTerm.trim().length > 0)}
              onBlur={() => setTimeout(() => setShowSuggestions(false), 300)}
              className="w-full pl-10 pr-4 py-2 border border-blue-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
              placeholder={userRole === 'staff' ? 'Search flowers, vases, accessories...' : 'Search individual products...'}
            />
          </div>
          
          {showSuggestions && searchTerm.trim().length > 0 && filteredTemplates.length === 0 && (
            <div className="absolute z-10 w-full mt-1 bg-white border border-gray-300 rounded-md shadow-lg p-3">
              <div className="text-gray-500 text-sm">No products found. Try a different search term.</div>
            </div>
          )}
          
          {showSuggestions && searchTerm.trim().length > 0 && filteredTemplates.length > 0 && (
            <div className="absolute z-10 w-full mt-1 bg-white border border-gray-300 rounded-md shadow-lg max-h-60 overflow-y-auto">
              {filteredTemplates.map((template: ProductTemplate) => {
                const hasInventory = template.inventoryCount !== undefined;
                const isLowStock = hasInventory && template.lowStockThreshold !== undefined && template.inventoryCount! <= template.lowStockThreshold!;
                const isOutOfStock = hasInventory && template.inventoryCount === 0;
                const isBunch = (template.unit ?? 'stem') === 'bunch';
                const fullRetail = template.retailPrice ?? Math.round(template.wholesaleCost * effectiveMarkup[isBunch ? 'bunch' : template.type] * 100) / 100;

                return (
                  <div
                    key={template.id}
                    onClick={() => !isOutOfStock && addItemFromTemplate(template)}
                    className={`p-3 hover:bg-gray-50 cursor-pointer border-b border-gray-100 last:border-b-0 ${
                      isOutOfStock ? 'opacity-50 cursor-not-allowed' : ''
                    }`}
                  >
                    <div className="flex justify-between items-center">
                      <div className="flex-1">
                        <div className="flex items-center gap-2">
                          <div className="font-medium text-gray-800">{template.name}</div>
                          {isBunch && (
                            <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-teal-100 text-teal-800">
                              per bunch
                            </span>
                          )}
                          {hasInventory && (
                            <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                              isOutOfStock
                                ? 'bg-red-100 text-red-800'
                                : isLowStock
                                ? 'bg-yellow-100 text-yellow-800'
                                : 'bg-green-100 text-green-800'
                            }`}>
                              {isOutOfStock ? 'Out of Stock' : `${template.inventoryCount} in stock`}
                            </span>
                          )}
                        </div>
                        <div className="text-sm text-gray-500">
                          ${fullRetail.toFixed(2)}{isBunch ? ' /bunch' : ''} • {template.type}
                        </div>
                      </div>
                      <div className="text-sm text-blue-600">
                        ${fullRetail.toFixed(2)} retail
                      </div>
                      {userRole === 'staff' && onRecordLoss && template.inventoryCount !== undefined && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setLossTemplate(template);
                            setLossQty('');
                            setLossReason('spoiled');
                            setLossNotes('');
                          }}
                          className="text-gray-400 hover:text-amber-600 transition-colors ml-2"
                          title="Record a loss for this product (spoiled, damaged, unsold)"
                        >
                          <TriangleAlert className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        </div>
        )}
      </div>

      {/* Staff loss history (no dollar values) */}
      {userRole === 'staff' && showLossHistory && (
        <div className="mb-6 border border-amber-200 rounded-lg overflow-hidden">
          <div className="bg-amber-50 px-4 py-2 text-sm font-medium text-amber-800">
            Recent losses you and your team recorded — undo puts the quantity back into inventory
          </div>
          <div className="divide-y divide-gray-100 max-h-64 overflow-y-auto">
            {losses.slice(0, 50).map((loss) => (
              <div key={loss.id} className="flex items-center justify-between px-4 py-2 text-sm">
                <div className="min-w-0">
                  <span className="font-medium text-gray-800">{loss.productName}</span>
                  <span className="text-gray-500"> — {loss.quantity} × {REASON_LABELS[loss.reason]}</span>
                  <span className="text-gray-400 text-xs ml-2">
                    {loss.lossDate.toLocaleDateString()}
                    {loss.recordedByName ? ` · ${loss.recordedByName}` : ''}
                    {loss.notes ? ` · "${loss.notes}"` : ''}
                  </span>
                </div>
                {onUndoLoss && (
                  <button
                    onClick={async () => {
                      try {
                        await onUndoLoss(loss.id);
                        showToast(`Undone — ${loss.quantity} × ${loss.productName} returned to inventory`, 'success');
                      } catch {
                        showToast('Failed to undo the loss. Please try again.', 'error');
                      }
                    }}
                    className="inline-flex items-center gap-1 text-xs text-gray-500 hover:text-red-600 transition-colors flex-shrink-0 ml-3"
                    title="Undo this loss — quantity returns to inventory"
                  >
                    <Undo2 className="w-3.5 h-3.5" />
                    Undo
                  </button>
                )}
              </div>
            ))}
            {losses.length === 0 && (
              <div className="px-4 py-3 text-sm text-gray-500">No losses recorded yet.</div>
            )}
          </div>
        </div>
      )}

      {/* Order Items */}
      {orderItems.length > 0 && (
        <>
        <div className="mb-6">
          <h3 className="text-lg font-medium text-gray-800 mb-4">Order Items</h3>
          <div className="space-y-3">
            {orderItems.map((item: OrderItem) => {
              const isBunchItem = (item.unit ?? 'stem') === 'bunch';
              return (
              <div key={item.id} className="bg-gray-50 rounded-lg p-4">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-3">
                    <h4 className="font-medium text-gray-800">{item.name}</h4>
                    <span className={`px-2 py-1 rounded-full text-xs font-medium ${getTypeColor(item.type)}`}>
                      {item.type}
                    </span>
                    {isBunchItem && (
                      <span className="px-2 py-1 rounded-full text-xs font-medium bg-teal-100 text-teal-800">
                        per bunch
                      </span>
                    )}
                  </div>
                  <button
                    onClick={() => removeItem(item.id)}
                    className="text-red-500 hover:text-red-700"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className={`grid gap-4 text-sm ${isBunchItem ? 'grid-cols-1 md:grid-cols-3' : 'grid-cols-1 md:grid-cols-4'}`}>
                  <div>
                    <label className="block text-gray-600 mb-1">
                      {isBunchItem ? 'Portion' : 'Quantity'}
                    </label>
                    {isBunchItem ? (
                      <div className="flex gap-1 bg-white border border-gray-300 rounded-md p-1">
                        {PORTION_DIVISORS.map(d => (
                          <button
                            key={d}
                            onClick={() => updateItemPortion(item.id, d)}
                            className={`flex-1 py-1 text-xs font-medium rounded transition-colors ${
                              (item.portionDivisor ?? 1) === d
                                ? 'bg-teal-500 text-white'
                                : 'text-gray-600 hover:bg-gray-100'
                            }`}
                          >
                            {PORTION_LABELS[d]}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => updateItemQuantity(item.id, item.quantity - 1)}
                          className="w-8 h-8 flex items-center justify-center bg-gray-200 rounded hover:bg-gray-300"
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                        <input
                          type="number"
                          min="1"
                          value={quantityInputs[item.id] ?? item.quantity.toString()}
                          onChange={e => {
                            setQuantityInputs(prev => ({ ...prev, [item.id]: e.target.value }));
                            const val = parseInt(e.target.value);
                            if (!isNaN(val) && val > 0) updateItemQuantity(item.id, val);
                          }}
                          onBlur={e => {
                            const val = parseInt(e.target.value);
                            if (isNaN(val) || val <= 0) {
                              setQuantityInputs(prev => ({ ...prev, [item.id]: item.quantity.toString() }));
                            } else {
                              setQuantityInputs(prev => { const next = { ...prev }; delete next[item.id]; return next; });
                            }
                          }}
                          className="w-14 text-center font-medium border border-gray-300 rounded px-1 py-1 focus:outline-none focus:ring-2 focus:ring-green-500"
                        />
                        <button
                          onClick={() => updateItemQuantity(item.id, item.quantity + 1)}
                          className="w-8 h-8 flex items-center justify-center bg-gray-200 rounded hover:bg-gray-300"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                    )}
                  </div>

                  {!isBunchItem && userRole !== 'staff' && (
                    <div>
                      <label className="block text-gray-600 mb-1">Wholesale Cost</label>
                      <div className="font-medium">${item.wholesaleCost.toFixed(2)}</div>
                    </div>
                  )}

                  <div>
                    <label className="block text-gray-600 mb-1">
                      {userRole === 'staff' ? 'Price Each' : 'Retail Price (Editable)'}
                    </label>
                    {userRole === 'staff' ? (
                      <div className="font-medium">${item.retailPrice.toFixed(2)}</div>
                    ) : (
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={item.retailPrice.toFixed(2)}
                        onChange={(e) => updateItemRetailPrice(item.id, parseFloat(e.target.value) || 0)}
                        className="w-full px-2 py-1 border border-gray-300 rounded text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                      />
                    )}
                  </div>

                  <div>
                    <label className="block text-gray-600 mb-1">
                      {userRole === 'staff' ? 'Total Cost' : 'Total Retail'}
                    </label>
                    <div className="font-bold text-blue-600">${item.totalRetail.toFixed(2)}</div>
                  </div>
                </div>
              </div>
              );
            })}
          </div>

          {/* Order Summary */}
          <div className="mt-6 bg-blue-50 rounded-lg p-4">
            <h4 className="font-medium text-gray-800 mb-3">Order Summary</h4>
            <div className={`grid gap-4 text-sm ${userRole === 'staff' ? 'grid-cols-1' : 'grid-cols-3'}`}>
              {userRole !== 'staff' && (
                <div>
                  <span className="text-gray-600">Total Wholesale:</span>
                  <div className="font-medium">${totalWholesale.toFixed(2)}</div>
                </div>
              )}
              <div>
                <span className="text-gray-600">
                  {userRole === 'staff' ? 'Total Order Cost:' : 'Total Retail:'}
                </span>
                <div className="font-medium text-blue-600">${totalRetail.toFixed(2)}</div>
              </div>
              {userRole !== 'staff' && (
                <div>
                  <span className="text-gray-600">Profit:</span>
                  <div className="font-bold text-green-700">${profit.toFixed(2)}</div>
                </div>
              )}
            </div>
          </div>
          {/* Budget Tracker */}
          {customerBudget && parseFloat(customerBudget) > 0 && (() => {
            const fullBudget = parseFloat(customerBudget);
            const laborPct = effectiveMarkup.laborPercent ?? 0;
            // Staff: use server-computed working budget (labor deducted server-side, never revealed)
            // Fall back to fullBudget while the RPC response is still in-flight
            const workingBudget = userRole === 'staff'
              ? (workingBudgetForStaff ?? fullBudget)
              : (laborPct > 0 ? fullBudget * (1 - laborPct / 100) : fullBudget);
            const remaining = workingBudget - totalRetail;
            const pct = Math.min((totalRetail / workingBudget) * 100, 100);
            const isOver = remaining < 0;
            const isClose = !isOver && remaining / workingBudget < 0.1;
            const barColor = isOver ? 'bg-red-500' : isClose ? 'bg-amber-400' : 'bg-emerald-500';
            const textColor = isOver ? 'text-red-700' : isClose ? 'text-amber-700' : 'text-emerald-700';
            const bgColor = isOver ? 'bg-red-50 border-red-200' : isClose ? 'bg-amber-50 border-amber-200' : 'bg-emerald-50 border-emerald-200';

            return (
              <div className={`mt-4 rounded-lg border p-4 ${bgColor}`}>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-sm font-semibold text-gray-700">Budget Tracker</span>
                  <span className={`text-sm font-bold ${textColor}`}>
                    {workingBudgetLoading
                      ? 'Calculating...'
                      : isOver
                        ? `Over budget by ${Math.abs(remaining).toFixed(2)}`
                        : `${remaining.toFixed(2)} remaining`}
                  </span>
                </div>
                <div className="w-full bg-gray-200 rounded-full h-2.5 mb-3 overflow-hidden">
                  <div
                    className={`h-2.5 rounded-full transition-all duration-300 ${barColor}`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <div className="grid grid-cols-3 text-xs text-gray-600 gap-2">
                  <div>
                    <div className="text-gray-500">{userRole === 'staff' ? 'Flower Budget' : 'Customer Price'}</div>
                    <div className="font-semibold text-gray-800">
                      {workingBudgetLoading ? '…' : `${workingBudget.toFixed(2)}`}
                    </div>
                  </div>
                  <div>
                    <div className="text-gray-500">Used so far</div>
                    <div className="font-semibold text-gray-800">${totalRetail.toFixed(2)}</div>
                  </div>
                  <div>
                    <div className="text-gray-500">{isOver ? 'Over by' : 'Remaining'}</div>
                    <div className={`font-bold ${textColor}`}>${Math.abs(remaining).toFixed(2)}</div>
                  </div>
                </div>
              </div>
            );
          })()}
        </div>

        {/* Order Details */}
        <div className="space-y-4">
          {/* Photo Capture */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">
              Arrangement Photo (Optional)
            </label>
            {photo ? (
              <div>
                <img
                  src={photo}
                  alt="Arrangement"
                  className="w-full max-h-56 object-contain rounded-lg border border-gray-200 bg-gray-50 mb-3"
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => photoInputRef.current?.click()}
                    className="flex items-center gap-2 px-4 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-md text-sm font-medium transition-colors"
                  >
                    <RefreshCw className="w-4 h-4" />
                    Retake
                  </button>
                  <button
                    type="button"
                    onClick={() => setPhoto('')}
                    className="flex items-center gap-2 px-4 py-2 bg-red-50 hover:bg-red-100 text-red-600 rounded-md text-sm font-medium transition-colors"
                  >
                    <X className="w-4 h-4" />
                    Remove
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => photoInputRef.current?.click()}
                className="w-full flex flex-col items-center justify-center gap-2 px-4 py-6 border-2 border-dashed border-emerald-300 rounded-lg text-emerald-700 hover:border-emerald-400 hover:bg-emerald-50 transition-colors cursor-pointer"
              >
                <Camera className="w-8 h-8 text-emerald-500" />
                <span className="font-medium">Take Photo</span>
                <span className="text-xs text-gray-500">Opens camera on phone/tablet — or choose from gallery on desktop</span>
              </button>
            )}
            <input
              ref={photoInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              onChange={handlePhotoUpload}
              className="hidden"
            />
          </div>

          {/* Staff Information - Always visible but more prominent for staff */}
          <div className={`grid grid-cols-1 md:grid-cols-2 gap-4 p-4 rounded-lg border-2 ${
            userRole === 'staff' 
              ? 'bg-purple-50 border-purple-300' 
              : 'bg-gray-50 border-gray-200'
          }`}>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                {userRole === 'staff' ? 'Your Name *' : 'Staff Member Name'}
              </label>
              <input
                type="text"
                value={staffName}
                onChange={(e) => setStaffName(e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                placeholder={userRole === 'staff' ? 'Enter your name' : 'Staff member who created this order'}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                {userRole === 'staff' ? 'Your Employee ID (Optional)' : 'Staff ID (Optional)'}
              </label>
              <input
                type="text"
                value={staffId}
                onChange={(e) => setStaffId(e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                placeholder={userRole === 'staff' ? 'Your employee ID' : 'Employee ID'}
              />
            </div>
            {userRole === 'staff' && (
              <div className="col-span-2 text-sm text-purple-700 bg-purple-100 p-2 rounded">
                💡 <strong>Your info will be included in all order records</strong> - This helps track who created each arrangement for accountability.
              </div>
            )}
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              Order Name *
            </label>
            <input
              type="text"
              value={orderName}
              onChange={(e) => setOrderName(e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
              placeholder="e.g., Wedding Centerpieces - Smith"
              required
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              Notes (Optional)
            </label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
              rows={3}
              placeholder="Additional notes about this order..."
            />
          </div>

          <div className="flex gap-3 flex-wrap">
            <button
              onClick={handleSaveOrder}
              className="flex-1 bg-blue-600 text-white py-2 px-4 rounded-md hover:bg-blue-700 transition-colors flex items-center justify-center gap-2"
            >
              <ShoppingCart className="w-4 h-4" />
              {editingOrderId ? 'Update Order' : 'Save Order'}
            </button>
            {userRole !== 'staff' && onSaveAsRecipe && orderItems.length > 0 && (
              <button
                onClick={() => {
                  setRecipeNameInput(orderName.trim() || '');
                  setShowRecipeModal(true);
                }}
                className="px-4 py-2 border border-emerald-300 text-emerald-700 rounded-md hover:bg-emerald-50 transition-colors flex items-center gap-2"
                title="Save this arrangement as a reusable recipe (products, quantities, labor and markup only)"
              >
                <BookOpen className="w-4 h-4" />
                Save to arrangement recipes
              </button>
            )}
            <button
              onClick={clearOrder}
              className="px-4 py-2 border border-gray-300 text-gray-700 rounded-md hover:bg-gray-50 transition-colors"
            >
              {editingOrderId ? 'Cancel' : 'Clear'}
            </button>
          </div>
        </div>
        </>
      )}

      {orderItems.length === 0 && (
        <div className="text-center py-8">
          <ShoppingCart className="w-12 h-12 text-gray-300 mx-auto mb-3" />
          <p className="text-gray-500">
            {userRole === 'staff' 
              ? arrangementMode === 'custom'
                ? 'Start typing to search for products and create your custom arrangement'
                : 'Search for a recipe above to start with, then customize as needed'
              : 'Start typing to search for products in your library'
            }
          </p>
          {userRole === 'staff' && (
            <div className="mt-4 p-4 bg-purple-50 rounded-lg max-w-md mx-auto">
              <h4 className="font-medium text-purple-800 mb-2">
                💡 {arrangementMode === 'custom' ? "Designer's Choice Tips:" : 'Recipe Customization Tips:'}
              </h4>
              <ul className="text-sm text-purple-700 text-left space-y-1">
                {arrangementMode === 'custom' ? (
                  <>
                    <li>• Search for "roses", "carnations", "vase", etc.</li>
                    <li>• Add products one by one to build your arrangement</li>
                    <li>• Watch the budget tracker as you build</li>
                    <li>• Adjust quantities to meet customer's budget</li>
                  </>
                ) : (
                  <>
                    <li>• Start with a recipe, then modify as needed</li>
                    <li>• Add or remove items to fit customer's budget</li>
                    <li>• Adjust quantities to personalize the arrangement</li>
                    <li>• Use recipes as inspiration, not strict rules</li>
                  </>
                )}
              </ul>
            </div>
          )}
        </div>
      )}
      {showRecipeModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg p-6 w-full max-w-md">
            <h3 className="text-lg font-semibold text-gray-800 mb-2">Save to arrangement recipes</h3>
            <p className="text-sm text-gray-500 mb-4">
              Saves the products, quantities, labor and markup as a reusable recipe. Customer and order details are not saved, and nothing is deducted from inventory.
            </p>
            <input
              type="text"
              value={recipeNameInput}
              onChange={(e) => setRecipeNameInput(e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-500 mb-1"
              placeholder="Recipe name, e.g., Classic Dozen Roses"
              autoFocus
            />
            {recipeNameInput.trim() && recipes.some((r: ArrangementRecipe) => r.name.toLowerCase() === recipeNameInput.trim().toLowerCase()) && (
              <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-2 mb-1">
                A recipe with this name already exists — choose a different name.
              </p>
            )}
            <div className="flex gap-3 mt-4">
              <button
                onClick={handleSaveAsRecipe}
                disabled={savingRecipe}
                className="flex-1 bg-emerald-600 text-white py-2 px-4 rounded-md hover:bg-emerald-700 transition-colors disabled:opacity-50"
              >
                {savingRecipe ? 'Saving...' : 'Save Recipe'}
              </button>
              <button
                onClick={() => setShowRecipeModal(false)}
                className="px-4 py-2 border border-gray-300 text-gray-700 rounded-md hover:bg-gray-50 transition-colors"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {lossTemplate && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg p-6 w-full max-w-md">
            <h3 className="text-lg font-semibold text-gray-800 mb-1">Record loss</h3>
            <p className="text-sm text-gray-500 mb-4">{lossTemplate.name}</p>
            <div className="grid grid-cols-2 gap-3 mb-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Quantity *</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={lossQty}
                  onChange={(e) => setLossQty(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-amber-500"
                  placeholder="e.g., 2"
                  autoFocus
                />
              </div>
            </div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Reason *</label>
            <select
              value={lossReason}
              onChange={(e) => setLossReason(e.target.value as LossReason)}
              className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-amber-500 mb-3"
            >
              <option value="spoiled">Spoiled</option>
              <option value="damaged">Damaged</option>
              <option value="unsold">Unsold / wilted</option>
              <option value="other">Other</option>
            </select>
            <label className="block text-sm font-medium text-gray-700 mb-1">Notes (optional)</label>
            <textarea
              value={lossNotes}
              onChange={(e) => setLossNotes(e.target.value)}
              rows={2}
              className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-amber-500 mb-4"
              placeholder="Any details about this loss..."
            />
            <div className="flex gap-3">
              <button
                onClick={handleRecordLoss}
                disabled={savingLoss}
                className="flex-1 bg-amber-600 text-white py-2 px-4 rounded-md hover:bg-amber-700 transition-colors disabled:opacity-50"
              >
                {savingLoss ? 'Saving...' : 'Record loss'}
              </button>
              <button
                onClick={() => setLossTemplate(null)}
                className="px-4 py-2 border border-gray-300 text-gray-700 rounded-md hover:bg-gray-50 transition-colors"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default OrderBuilder;