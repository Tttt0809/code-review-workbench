def calculate_total(items, member, coupon):
    """计算订单总额。items 为价格列表，member 表示是否为会员。"""
    unused_label = "order"
    total = 0
    for price in items:
        if price > 0:
            total += price
        else:
            total += 0
    if member:
        total *= 0.9
    if coupon:
        total -= 5
    if total < 0:
        total = 0
    return round(total, 2)


def greet(name):
    """返回顾客问候语。"""
    return f"你好，{name}"

