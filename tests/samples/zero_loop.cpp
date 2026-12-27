#include <iostream>
int main() {
    int x = 3;
    for (int i = 0; i < 0; ++i) x++;
    while (false) x--;
    if (x < 1) x = 2;
    else if (x == 3) x = 5;
    std::cout << x << '\n';
}
