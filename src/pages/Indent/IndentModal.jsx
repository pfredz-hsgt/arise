import React, { useState, useEffect, useRef } from 'react';
import {
    Form,
    Input,
    InputNumber,
    Typography,
    Tag,
    Button,
    message,
    Drawer,
    Tooltip,
} from 'antd';
import {
    Zap,
    Eye,
    Lock,
    ShoppingCart,
    MapPin,
    Layers
} from 'lucide-react';
import { api } from '../../lib/api';
import { getSourceColor, getPuchaseTypeColor, getStdKtColor, getUnitColor } from '../../lib/colorMappings';
import { useAuth } from '../../contexts/AuthContext';
import useIsMobile from '../../hooks/useIsMobile';
import IndentMobilePopup from './IndentMobilePopup';

const { Text } = Typography;
const { TextArea } = Input;

const IndentModal = ({ drug, visible, onClose, onSuccess, onDrugUpdate, width = 468 }) => {
    const isMobile = useIsMobile(768);
    const { user, isIssuer } = useAuth();
    const [form] = Form.useForm();

    const [loading, setLoading] = useState(false);
    const [balance, setBalance] = useState(null);
    const [maxQty, setMaxQty] = useState(null);

    const quantityInputRef = useRef(null);


    // Initialize state when drug changes or drawer opens
    useEffect(() => {
        if (drug && visible) {
            setBalance(drug.balance);
            setMaxQty(drug.max_qty);

            // Auto-calculate indent quantity: max_qty - balance
            const calculatedQty = calculateIndentQty(drug.max_qty, drug.balance);
            form.setFieldsValue({ quantity: calculatedQty, remarks: '' });
        }
    }, [drug, visible, form]);

    // Auto-focus quantity input when modal opens
    useEffect(() => {
        if (visible) {
            // Delay to ensure modal animation completes
            setTimeout(() => {
                if (quantityInputRef.current) {
                    quantityInputRef.current.focus();
                    quantityInputRef.current.select();
                }
            }, 400);
        }
    }, [visible]);





    const handleBalanceChange = (value) => {
        setBalance(value);

        // Recalculate indent quantity when balance changes
        const calculatedQty = calculateIndentQty(maxQty, value);
        form.setFieldsValue({ quantity: calculatedQty });
    };



    // Helper function to calculate indent quantity
    const calculateIndentQty = (maxQty, currentBalance) => {
        const max = parseInt(maxQty) || 0;
        const bal = parseInt(currentBalance) || 0;
        const result = max - bal;
        return result > 0 ? result.toString() : '0';
    };





    const handleClose = () => {
        onClose(false);
    };

    const handleQuantityChange = (value) => {
        if (value === 0) {
            message.warning('Quantity must be at least 1');
        }
    };

    const handleSubmit = async (values) => {
        if (isIssuer) {
            message.warning('Issuers have view-only access. Only Indenters can create indents.');
            return;
        }

        try {
            setLoading(true);

            // Validate quantity is at least 1
            if (!values.quantity || Number(values.quantity) < 1) {
                message.error('Quantity must be at least 1');
                setLoading(false);
                return;
            }

            await api.post('/indents', {
                item_id: drug.id,
                requested_qty: values.quantity,
                status: 'Draft', // will be changed to Pending after user press submit button, then will appear in Issuer Cart to be approved
                snapshot_max_qty: maxQty,
                snapshot_balance: balance,
                indent_remarks: values.remarks || null,
            });
            form.resetFields();
            onSuccess();
        } catch (error) {
            console.error('Error adding to cart:', error);
            if (!error.message?.includes('item details')) {
                message.error('Failed to add item to cart');
            }
        } finally {
            setLoading(false);
        }
    };



    // Handle Enter key shortcut
    useEffect(() => {
        const handleKeyDown = (e) => {
            if (e.defaultPrevented) return;

            if (visible && e.key === 'Enter' && !isIssuer) {
                e.preventDefault();
                e.stopPropagation();
                form.submit();
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [visible, form, isIssuer]);

    if (!drug) return null;

    if (isMobile) {
        return (
            <IndentMobilePopup
                drug={drug}
                visible={visible}
                onClose={onClose}
                onSuccess={onSuccess}
            />
        );
    }

    const suggestedQty = maxQty !== null && maxQty !== undefined && balance !== null && balance !== undefined
        ? Math.max(0, (parseInt(maxQty, 10) || 0) - (parseInt(balance, 10) || 0))
        : null;

    const locationParts = [
        drug.row ? `Row ${drug.row}` : null,
        drug.tingkat !== undefined && drug.tingkat !== null && drug.tingkat !== '' ? `Tingkat ${drug.tingkat}` : null,
        drug.petak ? `Petak ${drug.petak}` : null,
    ].filter(Boolean);

    return (
        <Drawer
            open={visible}
            onClose={handleClose}
            mask={false}
            zIndex={1000}
            width={width}
            placement="right"
            styles={{
                header: {
                    borderBottom: '1px solid #f1f5f9',
                    padding: '16px 20px',
                },
                body: {
                    padding: '18px 20px',
                    background: '#ffffff',
                },
                footer: {
                    borderTop: '1px solid #f1f5f9',
                    padding: '14px 20px',
                    background: '#f8fafc',
                },
                content: {
                    boxShadow: '-8px 0 28px rgba(0, 0, 0, 0.14)',
                    borderLeft: '1px solid #e2e8f0',
                },
            }}
            title={
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                        <div style={{
                            width: 36,
                            height: 36,
                            borderRadius: 10,
                            background: isIssuer ? '#eff6ff' : '#fff7ed',
                            border: `1px solid ${isIssuer ? '#bfdbfe' : '#fed7aa'}`,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: isIssuer ? '#2563eb' : '#ea580c',
                            flexShrink: 0,
                        }}>
                            {isIssuer ? <Eye size={18} /> : <Zap size={18} />}
                        </div>
                        <div style={{ minWidth: 0 }}>
                            <div style={{
                                fontSize: '15px',
                                fontWeight: 700,
                                color: '#0f172a',
                                fontFamily: "'Plus Jakarta Sans', sans-serif",
                                lineHeight: 1.25,
                            }}>
                                {isIssuer ? 'Drug Details (Issuer)' : 'Add to Urgent Indent'}
                            </div>
                            <div style={{ fontSize: '12px', color: '#64748b', fontWeight: 400, marginTop: 1 }}>
                                {isIssuer
                                    ? 'View drug quota, shelf location, and source.'
                                    : 'Verify balance and quantity to add to urgent cart.'}
                            </div>
                        </div>
                    </div>
                    {isIssuer && (
                        <Tag color="orange" style={{ margin: 0, fontWeight: 700, borderRadius: 6, flexShrink: 0 }}>
                            View Only
                        </Tag>
                    )}
                </div>
            }
            footer={
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 10 }}>
                    <Button
                        onClick={handleClose}
                        style={{ borderRadius: 8, fontWeight: 600, height: 38, padding: '0 16px' }}
                    >
                        {isIssuer ? 'Close' : 'Cancel'}
                    </Button>
                    {isIssuer ? (
                        <Tooltip title="Strictly for role Indenter only. Issuers are able to view only but not create any indent.">
                            <span>
                                <Button
                                    type="primary"
                                    disabled
                                    icon={<Lock size={14} />}
                                    style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: 6,
                                        borderRadius: 8,
                                        fontWeight: 600,
                                        height: 38,
                                        opacity: 0.6,
                                        cursor: 'not-allowed',
                                    }}
                                >
                                    Add to Cart
                                </Button>
                            </span>
                        </Tooltip>
                    ) : (
                        <Button
                            type="primary"
                            loading={loading}
                            onClick={() => form.submit()}
                            icon={<ShoppingCart size={15} />}
                            style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 6,
                                background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)',
                                border: 'none',
                                borderRadius: 8,
                                fontWeight: 600,
                                height: 38,
                                padding: '0 18px',
                                boxShadow: '0 2px 8px rgba(2, 132, 199, 0.28)',
                            }}
                        >
                            Add to Cart
                        </Button>
                    )}
                </div>
            }
        >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                {/* View-Only Banner for Issuer */}
                {isIssuer && (
                    <div style={{
                        background: '#eff6ff',
                        border: '1px solid #bfdbfe',
                        borderRadius: 10,
                        padding: '10px 14px',
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 10,
                        color: '#1e40af',
                    }}>
                        <Lock size={16} style={{ marginTop: 2, flexShrink: 0, color: '#2563eb' }} />
                        <div>
                            <div style={{ fontSize: '12.5px', fontWeight: 700 }}>View-Only Mode</div>
                            <div style={{ fontSize: '12px', color: '#1d4ed8', marginTop: 1, lineHeight: 1.4 }}>
                                Strictly for role Indenter only. Issuers can view drug details and quotas, but cannot create indents.
                            </div>
                        </div>
                    </div>
                )}

                {/* Drug Identity Card */}
                <div style={{
                    background: '#f8fafc',
                    border: '1px solid #e2e8f0',
                    borderRadius: 12,
                    padding: '14px 16px',
                }}>
                    <div style={{
                        fontSize: '15.5px',
                        fontWeight: 700,
                        color: '#0f172a',
                        fontFamily: "'Plus Jakarta Sans', sans-serif",
                        lineHeight: 1.35,
                        marginBottom: 8,
                    }}>
                        {drug.name}
                    </div>

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                        {drug.item_code && (
                            <span style={{
                                fontSize: '11.5px',
                                fontWeight: 700,
                                fontFamily: 'monospace',
                                color: '#475569',
                                background: '#e2e8f0',
                                padding: '2px 7px',
                                borderRadius: 4,
                            }}>
                                <Text copyable={{ text: drug.item_code }} style={{ fontSize: '11.5px', fontFamily: 'monospace', fontWeight: 700, color: '#475569' }}>
                                    {drug.item_code}
                                </Text>
                            </span>
                        )}
                        {drug.pku && (
                            <span style={{
                                fontSize: '11.5px',
                                fontWeight: 700,
                                color: '#c2410c',
                                background: '#fff7ed',
                                border: '1px solid #ffedd5',
                                padding: '2px 8px',
                                borderRadius: 6,
                            }}>
                                {drug.pku}
                            </span>
                        )}
                        {drug.main_unit && (
                            <Tag color={getUnitColor(drug.main_unit)} style={{ margin: 0, fontWeight: 700, fontSize: '11px', borderRadius: 4 }}>
                                {drug.main_unit}
                            </Tag>
                        )}
                        {drug.puchase_type && (
                            <Tag color={getPuchaseTypeColor(drug.puchase_type)} style={{ margin: 0, fontSize: '11px', fontWeight: 600, borderRadius: 4 }}>
                                {drug.puchase_type}
                            </Tag>
                        )}
                        {drug.std_kt && (
                            <Tag color={getStdKtColor(drug.std_kt)} style={{ margin: 0, fontSize: '11px', fontWeight: 600, borderRadius: 4 }}>
                                {drug.std_kt}
                            </Tag>
                        )}
                    </div>

                    {(locationParts.length > 0 || drug.indent_source) && (
                        <div style={{
                            display: 'flex',
                            flexWrap: 'wrap',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            marginTop: 10,
                            paddingTop: 10,
                            borderTop: '1px solid #e2e8f0',
                        }}>
                            {locationParts.length > 0 && (
                                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: '12px', color: '#475569', fontWeight: 600 }}>
                                    <MapPin size={13} color="#64748b" />
                                    <span>{locationParts.join(' · ')}</span>
                                </div>
                            )}
                            {drug.indent_source && (
                                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginLeft: 'auto' }}>
                                    <span style={{ fontSize: '11.5px', color: '#64748b', fontWeight: 600 }}>Indent From:</span>
                                    <Tag color={getSourceColor(drug.indent_source)} style={{ margin: 0, fontSize: '11.5px', fontWeight: 700, borderRadius: 4 }}>
                                        {drug.indent_source}
                                    </Tag>
                                </div>
                            )}
                        </div>
                    )}

                    {drug.remarks && (
                        <div style={{
                            marginTop: 10,
                            padding: '6px 10px',
                            background: '#fef3c7',
                            border: '1px solid #fde68a',
                            borderRadius: 6,
                            fontSize: '12px',
                            color: '#b45309',
                            fontWeight: 500,
                        }}>
                            Note: {drug.remarks}
                        </div>
                    )}
                </div>

                {/* Stock Telemetry Cards */}
                <div style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    gap: 12,
                }}>
                    {/* Max Qty */}
                    <div style={{
                        background: '#fff7ed',
                        border: '1px solid #ffedd5',
                        borderRadius: 12,
                        padding: '12px 14px',
                        display: 'flex',
                        flexDirection: 'column',
                        justifyContent: 'space-between',
                    }}>
                        <span style={{
                            fontSize: '11px',
                            color: '#c2410c',
                            fontWeight: 700,
                            textTransform: 'uppercase',
                            letterSpacing: '0.4px',
                            marginBottom: 4,
                        }}>
                            Max Qty
                        </span>
                        <div style={{
                            fontSize: '24px',
                            fontWeight: 800,
                            color: '#ea580c',
                            fontFamily: "'Plus Jakarta Sans', sans-serif",
                            lineHeight: 1.2,
                        }}>
                            {maxQty !== null && maxQty !== undefined ? maxQty : '-'}
                        </div>
                    </div>

                    {/* Shelf Balance */}
                    <div style={{
                        background: isIssuer ? '#f8fafc' : '#ffffff',
                        border: '1px solid #cbd5e1',
                        borderRadius: 12,
                        padding: '12px 14px',
                        boxShadow: '0 1px 2px rgba(0, 0, 0, 0.02)',
                    }}>
                        <span style={{
                            fontSize: '11px',
                            color: '#334155',
                            fontWeight: 700,
                            textTransform: 'uppercase',
                            letterSpacing: '0.4px',
                            display: 'block',
                            marginBottom: 6,
                        }}>
                            Shelf Balance
                        </span>
                        <InputNumber
                            value={balance}
                            onChange={handleBalanceChange}
                            placeholder="Balance"
                            style={{ width: '100%', borderRadius: 8, fontSize: '16px', fontWeight: 700 }}
                            min={0}
                            size="large"
                            inputMode="numeric"
                            disabled={isIssuer}
                        />
                    </div>
                </div>

                {/* Indent Form */}
                <Form
                    form={form}
                    layout="vertical"
                    onFinish={handleSubmit}
                    initialValues={{
                        quantity: '',
                        remarks: '',
                    }}
                >
                    <div style={{
                        padding: '16px',
                        background: '#ffffff',
                        border: '1px solid #e2e8f0',
                        borderRadius: 12,
                        boxShadow: '0 1px 3px rgba(0, 0, 0, 0.03)',
                        marginBottom: 14,
                    }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                            <span style={{
                                fontSize: '13px',
                                fontWeight: 700,
                                color: '#1e293b',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 6,
                            }}>
                                <Layers size={14} color="#0284c7" />
                                Indent Quantity
                            </span>
                            {suggestedQty !== null && !isIssuer && (
                                <Button
                                    size="small"
                                    type="dashed"
                                    onClick={() => form.setFieldsValue({ quantity: suggestedQty.toString() })}
                                    style={{
                                        color: '#0284c7',
                                        borderColor: '#bae6fd',
                                        fontSize: '11.5px',
                                        fontWeight: 600,
                                        borderRadius: 6,
                                    }}
                                >
                                    Suggested ({suggestedQty})
                                </Button>
                            )}
                        </div>

                        <Form.Item
                            name="quantity"
                            style={{ marginBottom: !isIssuer ? 10 : 0 }}
                            rules={[
                                { required: !isIssuer, message: 'Please enter indent quantity' },
                                {
                                    validator: (_, value) => {
                                        if (!isIssuer && value !== undefined && value !== null && value !== '' && Number(value) < 1) {
                                            return Promise.reject(new Error('Quantity must be at least 1'));
                                        }
                                        return Promise.resolve();
                                    }
                                },
                            ]}
                        >
                            <InputNumber
                                ref={quantityInputRef}
                                autoFocus={!isIssuer}
                                style={{
                                    width: '100%',
                                    borderRadius: 8,
                                    fontSize: '18px',
                                    fontWeight: 800,
                                }}
                                placeholder={isIssuer ? 'N/A (Issuer view only)' : 'Enter quantity'}
                                min={0}
                                size="large"
                                inputMode="numeric"
                                onChange={handleQuantityChange}
                                disabled={isIssuer}
                            />
                        </Form.Item>

                        {!isIssuer && (
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                                {[1, 2, 5, 10].map((step) => (
                                    <Button
                                        key={step}
                                        size="small"
                                        onClick={() => {
                                            const current = parseInt(form.getFieldValue('quantity'), 10) || 0;
                                            form.setFieldsValue({ quantity: (current + step).toString() });
                                        }}
                                        style={{ fontSize: '11.5px', borderRadius: 6, fontWeight: 600 }}
                                    >
                                        +{step}
                                    </Button>
                                ))}
                            </div>
                        )}
                    </div>

                    <Form.Item
                        name="remarks"
                        label={<span style={{ fontSize: '12.5px', fontWeight: 700, color: '#1e293b' }}>Remarks (Optional)</span>}
                        style={{ marginBottom: 0 }}
                    >
                        <TextArea
                            placeholder={isIssuer ? 'Remarks disabled for Issuer' : 'Enter remarks for issuer (optional)'}
                            rows={2}
                            disabled={isIssuer}
                            style={{ borderRadius: 8, fontSize: '13px' }}
                        />
                    </Form.Item>
                </Form>
            </div>
        </Drawer>
    );
};

export default IndentModal;
